import { spawn } from "node:child_process"
import type { Dirent } from "node:fs"
import {
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs"
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path"

import type { BootstrapConfig } from "../config/schema.js"
import { logger } from "../ui/logger.js"
import {
  detectPackageManager,
  installEnv,
  type PackageManager,
} from "./installer.js"

/**
 * Config filenames Next.js loads, in the same order as its CONFIG_FILES list.
 * The first file that exists is the one Next.js uses.
 * next.config.mts is loaded when Node's native TypeScript resolver is enabled.
 */
export const SUPPORTED_NEXT_CONFIG_FILENAMES = [
  "next.config.js",
  "next.config.mjs",
  "next.config.ts",
  "next.config.mts",
] as const

/**
 * Extensions Next.js documents as unsupported. They still mark a Next.js project
 * so the CLI can warn instead of missing the app.
 */
export const UNSUPPORTED_NEXT_CONFIG_FILENAMES = [
  "next.config.cjs",
  "next.config.cts",
] as const

/**
 * Default Next.js pageExtensions when next.config does not set them.
 */
const DEFAULT_PAGE_EXTENSIONS = ["tsx", "ts", "jsx", "js"]

/**
 * Directory names skipped while scanning for Next.js apps.
 */
const SKIP_DIR_NAMES = new Set([
  "node_modules",
  "bower_components",
  "coverage",
  "dist",
  "build",
  "out",
])

/**
 * Maximum directory depth when discovering Next.js apps.
 */
const MAX_SCAN_DEPTH = 6

/**
 * Next.js major versions treated as fully supported.
 */
const SUPPORTED_NEXT_MAJORS = [15, 16] as const

/**
 * Classification of a detected Next.js major version against supported majors.
 */
export type NextVersionSupport = "supported" | "below" | "above" | "unknown"

/**
 * Policy action chosen after classifying the Next.js version.
 */
export type NextVersionAction = "continue" | "upgrade" | "allow" | "ask-upgrade" | "ask-newer"

/**
 * Lightweight hints parsed from a next.config.* source file.
 */
export interface NextConfigHints {
  pageExtensions: string[]
  distDir?: string
  basePath?: string
  ignoredAppDir?: string
  hasWebpackConfig: boolean
  hasExperimentalTurbopack: boolean
}

/**
 * Detected App Router vs Pages Router layout for a Next.js project.
 */
export interface NextRouterLayout {
  appDir?: "app" | "src/app"
  pagesDir?: "pages" | "src/pages"
  hasSrcDir: boolean
  entryFile?: string
  instrumentationFile: string
  libDir: "lib" | "src/lib"
  pageExtensions: string[]
  shadowedAppDir: boolean
  shadowedPagesDir: boolean
}

/**
 * Discovered Next.js application under the scan root.
 */
export interface NextAppProject {
  rootDir: string
  relativeRoot: string
  configFile?: string
  rejectedConfigFile?: string
  extraConfigFiles: string[]
  packageName?: string
  nextSpecifier?: string
  nextVersion?: string
  nextMajor?: number
  versionSupport: NextVersionSupport
  layout: NextRouterLayout
  hints: NextConfigHints
  warnings: string[]
}

/**
 * Planned file paths and flags for injecting integrations into a Next app.
 */
export interface NextInjectionPlan {
  apps: NextAppProject[]
  roots: string[]
}

/**
 * Next options type used by this module.
 */
type NextOptions = Pick<BootstrapConfig["options"], "upgradeNext" | "allowUnsupportedNext">

/**
 * Command runner type used by this module.
 */
type CommandRunner = (
  command: string,
  args: string[],
  cwd: string,
) => Promise<void>

/**
 * Package manifest type used by this module.
 */
interface PackageManifest {
  name?: string
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
}

/**
 * Reads the Next.js major from a package.json specifier such as ^15.2.1 or 16.0.0.
 * workspace:*, catalog:, and file: specs without an embedded version return undefined.
 */
export function nextSpecifierMajor(spec: string | undefined): number | undefined {
  if (!spec) {
    return undefined
  }
  const trimmed = spec.trim()
  if (trimmed.length === 0) {
    return undefined
  }
  const semver = trimmed.match(/(\d+)\.\d+\.\d+/)
  if (semver?.[1]) {
    return Number(semver[1])
  }
  const majorOnly = trimmed.match(/(?:^|@)(\d+)$/)
  if (!majorOnly?.[1]) {
    return undefined
  }
  return Number(majorOnly[1])
}

/**
 * Classifies a Next.js major against the releases this CLI injects for: 15.x and 16.x.
 */
export function classifyNextMajor(major: number | undefined): NextVersionSupport {
  if (major === undefined || Number.isNaN(major)) {
    return "unknown"
  }
  if (major >= SUPPORTED_NEXT_MAJORS[0] && major <= SUPPORTED_NEXT_MAJORS[1]) {
    return "supported"
  }
  if (major < SUPPORTED_NEXT_MAJORS[0]) {
    return "below"
  }
  return "above"
}

/**
 * Chooses the version prompt for one app. Newer-than-16 apps are not offered an upgrade,
 * because the official codemod only moves forward.
 */
export function nextVersionAction(
  support: NextVersionSupport,
  flags: { upgradeNext: boolean; allowUnsupportedNext: boolean },
): NextVersionAction {
  if (support === "supported" || support === "unknown") {
    return "continue"
  }
  if (flags.allowUnsupportedNext) {
    return "allow"
  }
  if (support === "below" && flags.upgradeNext) {
    return "upgrade"
  }
  if (support === "below") {
    return "ask-upgrade"
  }
  return "ask-newer"
}

/**
 * Pulls the config keys that affect where Next.js looks for source files.
 * Next.js has no setting that renames the app directory; a string appDir is recorded and ignored.
 */
export function parseNextConfigHints(source: string): NextConfigHints {
  const parsedExtensions = readStringArray(source, "pageExtensions")
  return {
    pageExtensions: parsedExtensions && parsedExtensions.length > 0
      ? parsedExtensions
      : [...DEFAULT_PAGE_EXTENSIONS],
    distDir: readStringProperty(source, "distDir"),
    basePath: readStringProperty(source, "basePath"),
    ignoredAppDir: readStringProperty(source, "appDir"),
    hasWebpackConfig: /\bwebpack\s*[:(]/.test(source),
    hasExperimentalTurbopack: /experimental\s*:\s*\{[\s\S]*?\bturbopack\b/.test(source),
  }
}

/**
 * Resolves app/, src/app, pages/, and instrumentation the way Next.js 15 and 16 do.
 * Root app/ wins over src/app. A src/ directory makes Next load only src/instrumentation.*.
 */
export function resolveNextRouterLayout(rootDir: string): NextRouterLayout {
  const root = resolve(rootDir)
  const hints = readConfigHints(root)
  const pageExtensions = hints.pageExtensions
  const hasSrcDir = isDirectory(join(root, "src"))
  const rootApp = isDirectory(join(root, "app"))
  const srcApp = isDirectory(join(root, "src", "app"))
  const rootPages = isDirectory(join(root, "pages"))
  const srcPages = isDirectory(join(root, "src", "pages"))
  const appDir = rootApp ? "app" : srcApp ? "src/app" : undefined
  const pagesDir = rootPages ? "pages" : srcPages ? "src/pages" : undefined
  const srcLib = isDirectory(join(root, "src", "lib"))
  const rootLib = isDirectory(join(root, "lib"))
  const usesSrcRouter = appDir === "src/app" || pagesDir === "src/pages"
  const libDir = srcLib || (usesSrcRouter && !rootLib) ? "src/lib" : "lib"
  const entryFile = findRouterEntry(root, appDir, ["layout", "page"], pageExtensions)
    ?? findRouterEntry(root, pagesDir, ["_app", "index"], pageExtensions)

  return {
    appDir,
    pagesDir,
    hasSrcDir,
    entryFile,
    instrumentationFile: resolveInstrumentationFile(root, hasSrcDir, pageExtensions),
    libDir,
    pageExtensions,
    shadowedAppDir: rootApp && srcApp,
    shadowedPagesDir: rootPages && srcPages,
  }
}

/**
 * Returns the config file Next.js would load in this directory, if any.
 */
export function findSupportedNextConfig(dir: string): string | undefined {
  return SUPPORTED_NEXT_CONFIG_FILENAMES.find((name) => existsSync(join(dir, name)))
}

/**
 * Returns an unsupported next.config.* name when one is present.
 */
export function findUnsupportedNextConfig(dir: string): string | undefined {
  return UNSUPPORTED_NEXT_CONFIG_FILENAMES.find((name) => existsSync(join(dir, name)))
}

/**
 * Finds every Next.js app under scanRoot. Apps are directories that contain next.config.*,
 * or a next dependency plus an app/ or pages/ router directory.
 */
export function discoverNextApps(scanRoot: string): NextAppProject[] {
  const root = resolve(scanRoot)
  if (!existsSync(root) || !shouldScanTree(root)) {
    return []
  }
  const found: string[] = []
  walkNextProjects(root, 0, found)
  return [...new Set(found)]
    .map((dir) => inspectNextApp(dir, root))
    .filter((app): app is NextAppProject => app !== undefined)
    .sort((a, b) => a.relativeRoot.localeCompare(b.relativeRoot))
}

/**
 * Inspects one directory that contains a Next.js app.
 */
export function inspectNextApp(
  rootDir: string,
  scanRoot = rootDir,
): NextAppProject | undefined {
  const root = resolve(rootDir)
  const configFile = findSupportedNextConfig(root)
  const rejectedConfigFile = findUnsupportedNextConfig(root)
  const manifest = readManifest(root)
  const nextSpecifier = nextDependencySpec(manifest)
  if (!configFile && !rejectedConfigFile && !nextSpecifier) {
    return undefined
  }
  if (!configFile && !rejectedConfigFile && !hasRouterDirectory(root)) {
    return undefined
  }

  const installed = readInstalledNextVersion(root, resolve(scanRoot))
  const nextMajor = installed
    ? nextSpecifierMajor(installed)
    : nextSpecifierMajor(nextSpecifier)
  const versionSupport = classifyNextMajor(nextMajor)
  const layout = resolveNextRouterLayout(root)
  const hints = readConfigHints(root)
  const presentConfigs = [
    ...SUPPORTED_NEXT_CONFIG_FILENAMES,
    ...UNSUPPORTED_NEXT_CONFIG_FILENAMES,
  ].filter((name) => existsSync(join(root, name)))
  const activeConfig = configFile ?? rejectedConfigFile
  const extraConfigFiles = presentConfigs.filter((name) => name !== activeConfig)
  const project: NextAppProject = {
    rootDir: root,
    relativeRoot: toProjectRelative(scanRoot, root),
    configFile,
    rejectedConfigFile,
    extraConfigFiles,
    packageName: manifest?.name,
    nextSpecifier,
    nextVersion: installed ?? nextSpecifier,
    nextMajor,
    versionSupport,
    layout,
    hints,
    warnings: [],
  }
  project.warnings = collectNextWarnings(project)
  return project
}

/**
 * Picks injection directories. With no Next.js app, files stay in the target directory.
 * Several apps require an explicit selection.
 */
export function resolveNextInjectionPlan(
  scanRoot: string,
  nextApps: string[] | undefined,
): NextInjectionPlan {
  const root = resolve(scanRoot)
  const discovered = discoverNextApps(root)
  const requested = explicitNextApps(nextApps)
  if (discovered.length === 0) {
    if (requested) {
      throw new Error(
        `Could not find Next.js app(s) ${requested.join(", ")} under ${root}.`,
      )
    }
    return { apps: [], roots: [root] }
  }

  if (!requested) {
    if (discovered.length > 1) {
      throw new Error(
        `Found ${discovered.length} Next.js apps (${discovered.map((app) => app.relativeRoot).join(", ")}). `
        + "Pass --next-app for each app to configure, or run without --config to choose interactively.",
      )
    }
    const only = discovered[0]
    if (!only) {
      return { apps: [], roots: [root] }
    }
    return { apps: [only], roots: [only.rootDir] }
  }

  const byRelative = new Map(discovered.map((app) => [app.relativeRoot, app]))
  const missing: string[] = []
  const selected: NextAppProject[] = []
  for (const value of requested) {
    const rel = normalizeAppPath(root, value)
    const app = byRelative.get(rel)
    if (!app) {
      missing.push(rel)
      continue
    }
    selected.push(app)
  }
  if (missing.length > 0) {
    throw new Error(
      `Could not find Next.js app(s) ${missing.join(", ")}. `
      + `Found: ${discovered.map((app) => app.relativeRoot).join(", ")}.`,
    )
  }
  return {
    apps: selected,
    roots: selected.map((app) => app.rootDir),
  }
}

/**
 * One-line description used in logs and multiselect labels.
 */
export function describeNextApp(app: NextAppProject): string {
  const place = app.relativeRoot === "." ? "target root" : app.relativeRoot
  const config = app.configFile ?? app.rejectedConfigFile ?? "no next.config file"
  const router = [
    app.layout.appDir ? `App Router ${app.layout.appDir}` : undefined,
    app.layout.pagesDir ? `Pages Router ${app.layout.pagesDir}` : undefined,
  ].filter((part): part is string => Boolean(part)).join(", ") || "no app/ or pages/ directory"
  const version = app.nextVersion ? `Next.js ${app.nextVersion}` : "Next.js version unknown"
  return `${place}: ${config}, ${router}, ${version} (${app.versionSupport})`
}

/**
 * Multi-line structure report shown before the user confirms an app.
 */
export function describeNextAppDetail(app: NextAppProject): string {
  const lines = [describeNextApp(app)]
  if (app.packageName) {
    lines.push(`Package: ${app.packageName}`)
  }
  if (app.layout.entryFile) {
    lines.push(`Entry: ${app.layout.entryFile}`)
  }
  lines.push(`Instrumentation: ${app.layout.instrumentationFile}`)
  lines.push(`Helpers: ${app.layout.libDir}/`)
  if (!sameExtensions(app.layout.pageExtensions, DEFAULT_PAGE_EXTENSIONS)) {
    lines.push(`pageExtensions: ${app.layout.pageExtensions.join(", ")}`)
  }
  if (app.hints.distDir) {
    lines.push(`distDir is ${app.hints.distDir}. That is build output and does not move the app directory.`)
  }
  if (app.nextMajor === 15) {
    lines.push("Next.js 15 keeps request interception in middleware.ts. Turbopack is opt-in.")
  }
  if (app.nextMajor === 16) {
    lines.push(
      "Next.js 16 renames middleware.ts to proxy.ts and uses Turbopack by default. The app directory is still app/ or src/app.",
    )
  }
  for (const warning of app.warnings) {
    lines.push(warning)
  }
  return lines.join("\n")
}

/**
 * Explains an out-of-range Next.js version and how to proceed.
 */
export function unsupportedNextMessage(app: NextAppProject): string {
  const where = app.relativeRoot === "." ? "the target directory" : app.relativeRoot
  const version = app.nextVersion ?? "an unknown version"
  if (app.versionSupport === "above") {
    return `Next.js ${version} in ${where} is newer than the supported range (15.x-16.x). `
      + "The upgrade codemod only moves forward, so it cannot return this app to a supported release. "
      + "Re-run with --allow-unsupported-next to continue."
  }
  return `Next.js ${version} in ${where} is outside the supported range (15.x-16.x). `
    + "Re-run with --upgrade-next to run the official @next/codemod upgrade, "
    + "or --allow-unsupported-next to continue on this version."
}

/**
 * Warning when the installed or declared Next.js version could not be read.
 */
export function unknownNextVersionMessage(app: NextAppProject): string {
  const where = app.relativeRoot === "." ? "the target directory" : app.relativeRoot
  return `Could not read a Next.js version for ${where}. This CLI supports Next.js 15.x and 16.x and will continue.`
}

/**
 * Official Next.js upgrade command for the detected package manager.
 * `--yes` accepts the codemod defaults (React upgrade, Turbopack, recommended transforms).
 */
export function nextUpgradeInvocation(
  manager: PackageManager,
): { command: string; args: string[] } {
  const args = ["@next/codemod@canary", "upgrade", "latest", "--yes"]
  switch (manager) {
  case "pnpm":
    return { command: "pnpm", args: ["dlx", ...args] }
  case "yarn":
    return { command: "yarn", args: ["dlx", ...args] }
  case "bun":
    return { command: "bunx", args }
  case "npm":
  default:
    return { command: "npx", args: ["--yes", ...args] }
  }
}

/**
 * Runs a command in a directory and rejects when it exits non-zero or cannot start.
 */
export function runProcess(
  command: string,
  args: string[],
  cwd: string,
): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      cwd,
      env: installEnv(),
      stdio: "inherit",
      shell: process.platform === "win32",
    })
    child.on("error", reject)
    child.on("close", (code) => {
      if (code === 0) {
        resolvePromise()
        return
      }
      reject(new Error(`${command} ${args.join(" ")} exited with code ${code ?? "unknown"}`))
    })
  })
}

/**
 * Runs the official Next.js upgrade codemod in one app directory.
 */
export async function runNextUpgrade(
  appRoot: string,
  manager?: PackageManager,
  run: CommandRunner = runProcess,
): Promise<void> {
  const resolved = manager ?? detectPackageManager(appRoot)
  const { command, args } = nextUpgradeInvocation(resolved)
  logger.info(`Running ${command} ${args.join(" ")} in ${appRoot}`)
  await run(command, args, appRoot)
}

/**
 * Upgrades apps older than Next.js 15 when requested, or stops when the version is out of range.
 */
export async function enforceNextVersionPolicy(
  scanRoot: string,
  apps: NextAppProject[],
  options: NextOptions,
  upgrade: typeof runNextUpgrade = runNextUpgrade,
): Promise<NextAppProject[]> {
  const refreshed: NextAppProject[] = []
  for (const app of apps) {
    refreshed.push(await enforceOneNextApp(scanRoot, app, options, upgrade))
  }
  return refreshed
}

/**
 * Enforce one next app.
 */
async function enforceOneNextApp(
  scanRoot: string,
  app: NextAppProject,
  options: NextOptions,
  upgrade: typeof runNextUpgrade,
): Promise<NextAppProject> {
  if (app.versionSupport === "unknown") {
    logger.warn(unknownNextVersionMessage(app))
    return app
  }
  if (app.versionSupport === "supported") {
    return app
  }

  let current = app
  if (current.versionSupport === "below" && options.upgradeNext) {
    logger.info(
      `Upgrading ${current.relativeRoot} from Next.js ${current.nextVersion ?? "unknown"} with @next/codemod`,
    )
    await upgrade(current.rootDir, detectPackageManager(current.rootDir))
    current = inspectNextApp(current.rootDir, scanRoot) ?? current
    if (current.versionSupport === "supported" || current.versionSupport === "unknown") {
      logger.success(
        `Next.js is now ${current.nextVersion ?? "unknown"} in ${current.relativeRoot}`,
      )
      return current
    }
  }

  if (options.allowUnsupportedNext) {
    logger.warn(unsupportedNextMessage(current))
    return current
  }
  throw new Error(unsupportedNextMessage(current))
}

/**
 * Collect next warnings.
 */
function collectNextWarnings(app: NextAppProject): string[] {
  const warnings: string[] = []
  if (app.layout.shadowedAppDir) {
    warnings.push("Next.js uses app/ and ignores src/app when both exist.")
  }
  if (app.layout.shadowedPagesDir) {
    warnings.push("Next.js uses pages/ and ignores src/pages when both exist.")
  }
  if (!app.layout.appDir && !app.layout.pagesDir) {
    warnings.push(
      "No app/ or pages/ directory found next to the Next.js project. Next.js only looks for app or src/app, and pages or src/pages. The app directory cannot be renamed.",
    )
  }
  if (app.hints.ignoredAppDir) {
    warnings.push(
      `next.config sets appDir to "${app.hints.ignoredAppDir}". Next.js does not support renaming the app directory. It must be named app, or src/app when there is no root app/.`,
    )
  }
  if (!app.configFile && app.rejectedConfigFile) {
    warnings.push(
      `${app.rejectedConfigFile} is not loaded by Next.js. Supported names are next.config.js, next.config.mjs, next.config.ts, and next.config.mts.`,
    )
  }
  if (app.configFile && app.extraConfigFiles.length > 0) {
    warnings.push(
      `Next.js loads ${app.configFile} and ignores ${app.extraConfigFiles.join(", ")}.`,
    )
  }
  if (app.nextMajor === 16 && hasConventionFile(app.rootDir, "middleware")) {
    warnings.push(
      "Next.js 16 renamed middleware.ts to proxy.ts. The upgrade codemod can rename it. Keep middleware.ts only if you still need the Edge runtime.",
    )
  }
  if (app.nextMajor === 15 && hasConventionFile(app.rootDir, "proxy") && !hasConventionFile(app.rootDir, "middleware")) {
    warnings.push("proxy.ts is the Next.js 16 request interceptor. Next.js 15 still uses middleware.ts.")
  }
  if (app.nextMajor === 16 && app.hints.hasWebpackConfig) {
    warnings.push(
      "next.config includes a webpack option. Next.js 16 uses Turbopack for next build and fails when a webpack config is present unless the build opts out with --webpack.",
    )
  }
  if (app.nextMajor === 16 && app.hints.hasExperimentalTurbopack) {
    warnings.push(
      "Next.js 16 moved experimental.turbopack to the top-level turbopack option. The upgrade codemod rewrites this.",
    )
  }
  return warnings
}

/**
 * Returns whether convention file is present.
 */
function hasConventionFile(rootDir: string, base: string): boolean {
  const extensions = ["ts", "tsx", "js", "jsx", "mts", "mjs"]
  for (const folder of [".", "src"]) {
    for (const ext of extensions) {
      const rel = folder === "." ? `${base}.${ext}` : `src/${base}.${ext}`
      if (existsSync(join(rootDir, rel))) {
        return true
      }
    }
  }
  return false
}

/**
 * Whether a directory looks like a project or workspace root worth scanning.
 */
export function shouldScanTree(dir: string): boolean {
  const markers = [
    "package.json",
    "pnpm-workspace.yaml",
    "pnpm-workspace.yml",
    "lerna.json",
    "turbo.json",
    "nx.json",
    "yarn.lock",
    "pnpm-lock.yaml",
    "package-lock.json",
    "bun.lock",
    "bun.lockb",
    ...SUPPORTED_NEXT_CONFIG_FILENAMES,
    ...UNSUPPORTED_NEXT_CONFIG_FILENAMES,
  ]
  return markers.some((name) => existsSync(join(dir, name)))
}

/**
 * Walk next projects.
 */
function walkNextProjects(dir: string, depth: number, found: string[]): void {
  if (depth > MAX_SCAN_DEPTH) {
    return
  }
  let entries: Dirent[]
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  if (directoryLooksLikeNextApp(dir, entries)) {
    found.push(dir)
  }
  if (depth === MAX_SCAN_DEPTH) {
    return
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue
    }
    if (entry.name.startsWith(".") || SKIP_DIR_NAMES.has(entry.name)) {
      continue
    }
    walkNextProjects(join(dir, entry.name), depth + 1, found)
  }
}

/**
 * Directory looks like next app.
 */
function directoryLooksLikeNextApp(dir: string, entries: Dirent[]): boolean {
  const names = new Set(entries.map((entry) => entry.name))
  if (SUPPORTED_NEXT_CONFIG_FILENAMES.some((name) => names.has(name))) {
    return true
  }
  if (UNSUPPORTED_NEXT_CONFIG_FILENAMES.some((name) => names.has(name))) {
    return true
  }
  if (!names.has("package.json") || !hasRouterDirectory(dir)) {
    return false
  }
  return nextDependencySpec(readManifest(dir)) !== undefined
}

/**
 * Returns whether router directory is present.
 */
function hasRouterDirectory(dir: string): boolean {
  if (isDirectory(join(dir, "app")) || isDirectory(join(dir, "pages"))) {
    return true
  }
  return isDirectory(join(dir, "src", "app")) || isDirectory(join(dir, "src", "pages"))
}

/**
 * Reads config hints.
 */
function readConfigHints(rootDir: string): NextConfigHints {
  const configFile = findSupportedNextConfig(rootDir) ?? findUnsupportedNextConfig(rootDir)
  if (!configFile) {
    return parseNextConfigHints("")
  }
  try {
    return parseNextConfigHints(readFileSync(join(rootDir, configFile), "utf8"))
  } catch {
    return parseNextConfigHints("")
  }
}

/**
 * Resolves instrumentation file.
 */
function resolveInstrumentationFile(
  rootDir: string,
  hasSrcDir: boolean,
  pageExtensions: string[],
): string {
  for (const ext of pageExtensions) {
    const rel = hasSrcDir ? `src/instrumentation.${ext}` : `instrumentation.${ext}`
    if (existsSync(join(rootDir, rel))) {
      return rel
    }
  }
  const ext = chooseNewExtension(pageExtensions)
  return hasSrcDir ? `src/instrumentation.${ext}` : `instrumentation.${ext}`
}

/**
 * Choose new extension.
 */
function chooseNewExtension(pageExtensions: string[]): string {
  const preferred = ["ts", "tsx", "mts", "js", "mjs", "jsx"]
  return preferred.find((ext) => pageExtensions.includes(ext)) ?? pageExtensions[0] ?? "ts"
}

/**
 * Finds router entry.
 */
function findRouterEntry(
  rootDir: string,
  routerDir: string | undefined,
  bases: string[],
  pageExtensions: string[],
): string | undefined {
  if (!routerDir) {
    return undefined
  }
  for (const base of bases) {
    for (const ext of pageExtensions) {
      const rel = `${routerDir}/${base}.${ext}`
      if (existsSync(join(rootDir, rel))) {
        return rel
      }
    }
  }
  return undefined
}

/**
 * Reads installed next version.
 */
function readInstalledNextVersion(appRoot: string, scanRoot: string): string | undefined {
  let dir = resolve(appRoot)
  const stop = resolve(scanRoot)
  while (true) {
    const version = readPackageVersion(join(dir, "node_modules", "next", "package.json"))
    if (version) {
      return version
    }
    if (dir === stop) {
      return undefined
    }
    const parent = dirname(dir)
    if (parent === dir) {
      return undefined
    }
    dir = parent
  }
}

/**
 * Reads package version.
 */
function readPackageVersion(file: string): string | undefined {
  if (!existsSync(file)) {
    return undefined
  }
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown
    if (!isRecord(parsed) || typeof parsed.version !== "string") {
      return undefined
    }
    return parsed.version
  } catch {
    return undefined
  }
}

/**
 * Reads manifest.
 */
function readManifest(dir: string): PackageManifest | undefined {
  const file = join(dir, "package.json")
  if (!existsSync(file)) {
    return undefined
  }
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown
    if (!isRecord(parsed)) {
      return undefined
    }
    return {
      name: typeof parsed.name === "string" ? parsed.name : undefined,
      dependencies: readStringMap(parsed.dependencies),
      devDependencies: readStringMap(parsed.devDependencies),
      peerDependencies: readStringMap(parsed.peerDependencies),
    }
  } catch {
    return undefined
  }
}

/**
 * Next dependency spec.
 */
function nextDependencySpec(manifest: PackageManifest | undefined): string | undefined {
  if (!manifest) {
    return undefined
  }
  return manifest.dependencies?.next
    ?? manifest.devDependencies?.next
    ?? manifest.peerDependencies?.next
}

/**
 * Reads string map.
 */
function readStringMap(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) {
    return undefined
  }
  const entries: Record<string, string> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string") {
      entries[key] = entry
    }
  }
  return entries
}

/**
 * Reads string property.
 */
function readStringProperty(source: string, key: string): string | undefined {
  const match = source.match(new RegExp(`\\b${key}\\s*:\\s*["'\`]([^"'\`]+)["'\`]`))
  return match?.[1]
}

/**
 * Reads string array.
 */
function readStringArray(source: string, key: string): string[] | undefined {
  const match = source.match(new RegExp(`\\b${key}\\s*:\\s*\\[([^\\]]*)\\]`))
  const body = match?.[1]
  if (body === undefined) {
    return undefined
  }
  return [...body.matchAll(/["'`]([^"'`]+)["'`]/g)]
    .map((part) => part[1] ?? "")
    .filter((part) => part.length > 0)
}

function explicitNextApps(nextApps: string[] | undefined): string[] | undefined {
  if (!nextApps || nextApps.length === 0) {
    return undefined
  }
  return nextApps
}

function normalizeAppPath(scanRoot: string, value: string): string {
  const absolute = resolve(scanRoot, value)
  const rel = relative(scanRoot, absolute)
  if (rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(`Next.js app path ${value} is outside ${scanRoot}`)
  }
  return toPosix(rel)
}

function toProjectRelative(scanRoot: string, dir: string): string {
  return toPosix(relative(resolve(scanRoot), resolve(dir)))
}

function toPosix(value: string): string {
  if (value === "") {
    return "."
  }
  return value.split(sep).join("/")
}

function sameExtensions(left: string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((ext, index) => ext === right[index])
}

function isDirectory(path: string): boolean {
  if (!existsSync(path)) {
    return false
  }
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
