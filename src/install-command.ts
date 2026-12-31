import { execFileSync } from "node:child_process"
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import { homedir } from "node:os"
import { delimiter, dirname, join, resolve, sep } from "node:path"
import { createInterface } from "node:readline/promises"
import { fileURLToPath } from "node:url"

import {
  DEFAULT_COMMAND_NAME,
  invokedBinaryName,
  isDirectRun,
  SUGGESTED_COMMAND_NAMES,
} from "./cli-meta.js"

/**
 * Result of configuring the user-facing command name after a global install or link.
 */
export interface InstallCommandResult {
  skipped: boolean
  commandName: string
  renamed: boolean
  reason?: string
}

/**
 * Injectable I/O used by tests and the postinstall entrypoint.
 */
export interface InstallCommandIo {
  env: NodeJS.ProcessEnv
  stdinIsTty: boolean
  prompt: (message: string) => Promise<string>
  log: (message: string) => void
  warn: (message: string) => void
}

/**
 * Collision details for an existing `bootstrap` command or alias.
 */
export interface CommandCollision {
  commands: string[]
  aliases: string[]
}

const COMMAND_NAME_RE = /^[A-Za-z][A-Za-z0-9._-]*$/
const ALIAS_FILES = [
  ".zshrc",
  ".zprofile",
  ".zshenv",
  ".bashrc",
  ".bash_profile",
  ".bash_aliases",
  ".profile",
  join(".config", "fish", "config.fish"),
]

/**
 * True when npm or Yarn is installing or linking this package globally.
 *
 * @param env - Process environment from the package manager lifecycle.
 * @returns Whether the install should configure a global command name.
 */
export function isGlobalPackageInstall(env: NodeJS.ProcessEnv = process.env): boolean {
  const globalFlag = env.npm_config_global
  if (globalFlag === "true" || globalFlag === "1") {
    return true
  }
  return env.npm_command === "link"
}

/**
 * Returns true when `name` is a safe executable basename.
 *
 * @param name - Candidate command name.
 * @returns Whether the name can be installed on PATH.
 */
export function isValidCommandName(name: string): boolean {
  return COMMAND_NAME_RE.test(name)
}

/**
 * Locates the package root from this module, whether running from `src` or `dist`.
 *
 * @param fromUrl - Module URL of the install helper.
 * @returns Absolute package root containing package.json.
 */
export function packageRootFrom(fromUrl: string = import.meta.url): string {
  return resolve(dirname(fileURLToPath(fromUrl)), "..")
}

/**
 * Finds every executable named `command` on PATH.
 *
 * @param command - Command basename to search for.
 * @param env - Environment that supplies PATH and PATHEXT.
 * @returns Absolute paths of matching executables, in PATH order.
 */
export function findCommandsOnPath(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const pathValue = env.PATH ?? env.Path ?? ""
  const extensions = process.platform === "win32"
    ? (env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";").filter(Boolean)
    : [""]
  const found: string[] = []
  for (const dir of pathValue.split(delimiter)) {
    if (!dir) {
      continue
    }
    for (const extension of extensions) {
      const candidate = join(dir, `${command}${extension}`)
      if (isExecutable(candidate)) {
        found.push(candidate)
      }
    }
  }
  return found
}

/**
 * Finds shell aliases or functions named `command` in common rc files.
 *
 * @param command - Command basename to search for.
 * @param homeDir - Home directory that contains shell rc files.
 * @returns Rc file paths that define the alias or function.
 */
export function findCommandAliases(
  command: string,
  homeDir: string = homedir(),
): string[] {
  const escaped = command.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const patterns = [
    new RegExp(`^\\s*alias\\s+${escaped}=`, "m"),
    new RegExp(`^\\s*alias\\s+${escaped}\\s+`, "m"),
    new RegExp(`^\\s*alias\\s+${escaped}\\s*=`, "m"),
    new RegExp(`^\\s*${escaped}\\s*\\(\\s*\\)`, "m"),
    new RegExp(`^\\s*function\\s+${escaped}\\b`, "m"),
  ]
  const matches: string[] = []
  for (const relative of ALIAS_FILES) {
    const filePath = join(homeDir, relative)
    if (!existsSync(filePath)) {
      continue
    }
    const contents = readFileSync(filePath, "utf8")
    if (patterns.some((pattern) => pattern.test(contents))) {
      matches.push(filePath)
    }
  }
  return matches
}

/**
 * Detects whether `bootstrap` already exists as a foreign command or alias.
 *
 * @param ourEntry - Absolute path to this package's CLI entry.
 * @param env - Environment used for PATH lookup.
 * @param homeDir - Home directory used for alias lookup.
 * @returns Foreign command paths and alias files, if any.
 */
export function detectBootstrapCollision(
  ourEntry: string,
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = homedir(),
): CommandCollision {
  const commands = findCommandsOnPath(DEFAULT_COMMAND_NAME, env).filter(
    (candidate) => !isOurCommand(candidate, ourEntry),
  )
  return {
    commands,
    aliases: findCommandAliases(DEFAULT_COMMAND_NAME, homeDir),
  }
}

/**
 * Configures the global command name after `npm i -g` or `npm link`.
 *
 * @param options - Optional package root and I/O overrides.
 * @returns Installed command name and whether the install was skipped.
 */
export async function configureInstalledCommand(options: {
  packageRoot?: string
  binDir?: string
  force?: boolean
  io?: Partial<InstallCommandIo>
} = {}): Promise<InstallCommandResult> {
  const io = resolveIo(options.io)
  const packageRoot = options.packageRoot ?? packageRootFrom()
  const ourEntry = join(packageRoot, "dist", "index.js")
  const binDir = options.binDir ?? globalBinDir(io.env)

  if (!options.force && !isGlobalPackageInstall(io.env)) {
    return { skipped: true, commandName: DEFAULT_COMMAND_NAME, renamed: false, reason: "local" }
  }
  if (!existsSync(ourEntry)) {
    io.warn("Bootstrap CLI build output is missing; skip command install.")
    return {
      skipped: true,
      commandName: DEFAULT_COMMAND_NAME,
      renamed: false,
      reason: "missing-build",
    }
  }

  const collision = detectBootstrapCollision(ourEntry, io.env, io.env.HOME ?? homedir())
  if (collision.commands.length === 0 && collision.aliases.length === 0) {
    return { skipped: false, commandName: DEFAULT_COMMAND_NAME, renamed: false }
  }

  const requested = io.env.BOOTSTRAP_COMMAND_NAME?.trim()
  const chosen = requested && isValidCommandName(requested) && requested !== DEFAULT_COMMAND_NAME
    ? requested
    : await promptForCommandName(collision, io, ourEntry)

  if (!chosen || chosen === DEFAULT_COMMAND_NAME) {
    io.warn(
      "Kept `bootstrap-cli` as the installed command. "
      + "`bootstrap` was left unchanged because it already exists.",
    )
    removeOurCommand(DEFAULT_COMMAND_NAME, ourEntry, binDir)
    return {
      skipped: false,
      commandName: "bootstrap-cli",
      renamed: true,
      reason: "collision",
    }
  }

  installNamedCommand(chosen, ourEntry, binDir)
  removeOurCommand(DEFAULT_COMMAND_NAME, ourEntry, binDir)
  io.log(`Installed command: ${chosen}`)
  return { skipped: false, commandName: chosen, renamed: true, reason: "collision" }
}

/**
 * Postinstall entrypoint used by npm lifecycle scripts.
 */
export async function runInstallCommand(): Promise<void> {
  await configureInstalledCommand()
}

/**
 * Re-checks command-name collisions when the CLI is launched as `bootstrap`.
 * npm 11 may skip postinstall scripts unless they are explicitly allowed.
 *
 * @param argv - Process argv including node and script path.
 * @returns Configuration result, or a skip when no check is needed.
 */
export async function ensureInstalledCommandName(
  argv: readonly string[] = process.argv,
  io?: Partial<InstallCommandIo>,
): Promise<InstallCommandResult> {
  if (invokedBinaryName(argv) !== DEFAULT_COMMAND_NAME) {
    return {
      skipped: true,
      commandName: DEFAULT_COMMAND_NAME,
      renamed: false,
      reason: "not-bootstrap",
    }
  }
  if (isMetaArgv(argv)) {
    return { skipped: true, commandName: DEFAULT_COMMAND_NAME, renamed: false, reason: "meta" }
  }
  const invoked = argv[1]
  if (!invoked || invoked.includes(`${sep}node_modules${sep}`) || invoked.includes("/_npx/")) {
    return { skipped: true, commandName: DEFAULT_COMMAND_NAME, renamed: false, reason: "local-bin" }
  }
  return configureInstalledCommand({
    force: true,
    binDir: dirname(invoked),
    io,
  })
}

function isMetaArgv(argv: readonly string[]): boolean {
  return argv.some((arg) => (
    arg === "-h"
    || arg === "--help"
    || arg === "-v"
    || arg === "-V"
    || arg === "--version"
  ))
}

function resolveIo(overrides: Partial<InstallCommandIo> | undefined): InstallCommandIo {
  return {
    env: overrides?.env ?? process.env,
    stdinIsTty: overrides?.stdinIsTty ?? Boolean(process.stdin.isTTY),
    prompt: overrides?.prompt ?? defaultPrompt,
    log: overrides?.log ?? ((message) => console.log(message)),
    warn: overrides?.warn ?? ((message) => console.warn(message)),
  }
}

async function defaultPrompt(message: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  try {
    return await rl.question(message)
  } finally {
    rl.close()
  }
}

async function promptForCommandName(
  collision: CommandCollision,
  io: InstallCommandIo,
  ourEntry: string,
): Promise<string | undefined> {
  io.warn(formatCollisionWarning(collision))
  if (!io.stdinIsTty) {
    io.warn(
      "No TTY available to choose a command name. "
      + "Set BOOTSTRAP_COMMAND_NAME to crossing-bootstrap or tool-bootstrap, "
      + "or invoke bootstrap-cli.",
    )
    return undefined
  }

  const suggestions = availableSuggestions(io)
  io.log("Choose a different command name for Bootstrap CLI:")
  suggestions.forEach((name, index) => {
    io.log(`  [${index + 1}] ${name}`)
  })
  io.log(`  [${suggestions.length + 1}] custom name`)

  for (;;) {
    const answer = (await io.prompt("Command name or number: ")).trim()
    const selected = await resolvePromptAnswer(answer, suggestions, io)
    if (!selected) {
      io.warn("Enter a suggested number or a command name such as crossing-bootstrap.")
      continue
    }
    if (!isValidCommandName(selected)) {
      io.warn("Use a command name that starts with a letter and contains letters, numbers, ., _, or -.")
      continue
    }
    if (selected === DEFAULT_COMMAND_NAME) {
      io.warn("`bootstrap` is already taken. Choose a different name.")
      continue
    }
    const taken = findCommandsOnPath(selected, io.env).filter(
      (candidate) => !isOurCommand(candidate, ourEntry),
    )
    if (taken.length > 0) {
      io.warn(`${selected} already exists at ${taken[0]}. Choose another name.`)
      continue
    }
    return selected
  }
}

function availableSuggestions(io: InstallCommandIo): string[] {
  return SUGGESTED_COMMAND_NAMES.filter((name) => findCommandsOnPath(name, io.env).length === 0)
}

async function resolvePromptAnswer(
  answer: string,
  suggestions: readonly string[],
  io: InstallCommandIo,
): Promise<string | undefined> {
  if (/^\d+$/.test(answer)) {
    const index = Number(answer)
    if (index >= 1 && index <= suggestions.length) {
      return suggestions[index - 1]
    }
    if (index === suggestions.length + 1) {
      const custom = (await io.prompt("Custom command name: ")).trim()
      return custom.length > 0 ? custom : undefined
    }
  }
  return answer.length > 0 ? answer : undefined
}

function formatCollisionWarning(collision: CommandCollision): string {
  const lines = ["A `bootstrap` command or alias already exists on this system:"]
  for (const command of collision.commands) {
    lines.push(`  command: ${command}`)
  }
  for (const alias of collision.aliases) {
    lines.push(`  alias: ${alias}`)
  }
  return lines.join("\n")
}

function installNamedCommand(
  commandName: string,
  ourEntry: string,
  binDir: string,
): void {
  mkdirSync(binDir, { recursive: true })
  const destination = commandDestination(binDir, commandName)
  if (existsSync(destination) && !isOurCommand(destination, ourEntry)) {
    throw new Error(`${commandName} already exists at ${destination}`)
  }
  writeCommandShim(destination, ourEntry)
}

function removeOurCommand(
  commandName: string,
  ourEntry: string,
  binDir: string,
): void {
  const destination = commandDestination(binDir, commandName)
  if (existsSync(destination) && isOurCommand(destination, ourEntry)) {
    unlinkSync(destination)
  }
}

function writeCommandShim(destination: string, ourEntry: string): void {
  if (existsSync(destination)) {
    unlinkSync(destination)
  }
  if (process.platform === "win32") {
    writeFileSync(
      destination,
      `@ECHO off\r\nnode "${ourEntry}" %*\r\n`,
      "utf8",
    )
    return
  }
  symlinkSync(ourEntry, destination)
  chmodSync(destination, 0o755)
}

function commandDestination(binDir: string, commandName: string): string {
  return process.platform === "win32"
    ? join(binDir, `${commandName}.cmd`)
    : join(binDir, commandName)
}

function globalBinDir(env: NodeJS.ProcessEnv): string {
  const prefix = env.npm_config_prefix
    ?? env.PREFIX
    ?? readNpmGlobalPrefix()
  if (!prefix) {
    throw new Error("Unable to resolve the global npm prefix for command installation")
  }
  return process.platform === "win32" ? prefix : join(prefix, "bin")
}

function readNpmGlobalPrefix(): string | undefined {
  try {
    const npmBin = process.platform === "win32" ? "npm.cmd" : "npm"
    return execFileSync(npmBin, ["prefix", "-g"], { encoding: "utf8" }).trim()
  } catch {
    return undefined
  }
}

function isExecutable(candidate: string): boolean {
  try {
    const stats = lstatSync(candidate)
    if (!stats.isFile() && !stats.isSymbolicLink()) {
      return false
    }
    accessSync(candidate, constants.X_OK)
    return true
  } catch {
    return false
  }
}

function isOurCommand(candidate: string, ourEntry: string): boolean {
  if (realpathEquals(candidate, ourEntry)) {
    return true
  }
  return shimMentionsPackage(candidate, ourEntry)
}

function realpathEquals(left: string, right: string): boolean {
  try {
    return realpathSync(left) === realpathSync(right)
  } catch {
    return false
  }
}

function shimMentionsPackage(candidate: string, ourEntry: string): boolean {
  try {
    const contents = readFileSync(candidate, "utf8")
    return contents.includes(ourEntry) || contents.includes("@crossingcontour/bootstrap-cli")
  } catch {
    return false
  }
}

const isInstallDirectRun = isDirectRun(import.meta.url, process.argv[1])

if (isInstallDirectRun) {
  void runInstallCommand().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    console.warn(`Bootstrap CLI command install skipped: ${message}`)
  })
}
