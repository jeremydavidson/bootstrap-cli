import { existsSync, readFileSync } from "node:fs"
import { relative, resolve, sep } from "node:path"

import * as p from "@clack/prompts"
import { Command, CommanderError } from "commander"
import pc from "picocolors"

import { listAdapters } from "./adapters/index.js"
import { invokedCommandName, isDirectRun, readCliVersion } from "./cli-meta.js"
import {
  type BootstrapConfig,
  type MasterTokens,
  parseBootstrapConfig,
  type ServiceId,
  type ServicesConfig,
} from "./config/schema.js"
import { detectApps, type DetectedApps, resolvePulumiProjects } from "./engine/app-plan.js"
import { describeExpoApp } from "./engine/expo/discover.js"
import { detectPackageManager } from "./engine/installer.js"
import {
  describeNextApp,
  describeNextAppDetail,
  inspectNextApp,
  type NextAppProject,
  nextUpgradeInvocation,
  nextVersionAction,
  runNextUpgrade,
  unsupportedNextMessage,
} from "./engine/next-app.js"
import { describePulumiProject, type PulumiProject } from "./engine/pulumi/discover.js"
import {
  type BootstrapConfigSaveMode,
  runBootstrap,
  saveBootstrapConfig,
  saveBootstrapSecrets,
} from "./engine/runner.js"
import { ensureInstalledCommandName } from "./install-command.js"
import { logger } from "./ui/logger.js"

/**
 * Commander CLI flags parsed from argv for a bootstrap-cli run.
 */
interface CliOptions {
  config?: string
  nonInteractive?: boolean
  dir?: string
  dryRun?: boolean
  skipValidation?: boolean
  walkthrough?: boolean
  injectTestHarness?: boolean
  nextApp?: string[]
  expoApp?: string[]
  pulumiProject?: string[]
  pulumiStack?: string[]
  pulumiOverwrite?: boolean
  upgradeNext?: boolean
  allowUnsupportedNext?: boolean
  infra?: boolean
}

/**
 * Per-service hints shown when prompting for master API tokens interactively.
 */
const TOKEN_HINTS: Partial<Record<ServiceId, string>> = {
  sentry: "User/Org Auth Token with project:read (project:write to create)",
  posthog: "Personal API Key (phx_…), not project key phc_…",
  resend: "Resend API key (re_…)",
  brevo: "Brevo API key (xkeysib-…) from SMTP & API → API keys",
  ses: "AWS secret access key (when setupAuthMode is accessKey)",
  twilio: "Twilio Auth Token from Console → Account → API keys & tokens",
  telnyx: "Telnyx API v2 key (KEY…) from Portal → Auth → API Keys",
  betterstack: "Better Stack Global API token (Uptime + Telemetry + Errors)",
  turso: "Turso API token",
  grafana: "Grafana.com Cloud API token (stacks:read, accesspolicies:write)",
  newrelic: "User API key to create an ingest key, or an ingest license key in existing mode",
  otlp: "Optional bearer token; custom headers can be supplied in config",
  clerk: "Clerk Platform API token, or a Clerk instance secret key in existing mode",
  algolia: "Algolia admin API key (never expose this to the browser)",
}

/**
 * Builds a BootstrapConfig by prompting for target dir, Next apps, services, and tokens.
 *
 * @param options - CLI flags that seed defaults for the interactive flow.
 * @returns Fully populated config ready for {@link runBootstrap}.
 */
async function promptInteractiveConfig(
  options: CliOptions,
): Promise<BootstrapConfig> {
  p.intro(pc.bgCyan(pc.black(" bootstrap-cli ")))

  const targetDirResult = await p.text({
    message: "Target application directory",
    initialValue: options.dir ?? process.cwd(),
    validate: (v) => (v && v.length > 0 ? undefined : "Required"),
  })
  if (p.isCancel(targetDirResult)) {
    p.cancel("Cancelled.")
    process.exit(0)
  }

  const targetDir = resolve(String(targetDirResult))
  const selection = await promptAppSelection(targetDir, {
    nextApps: cliNextApps(options),
    expoApps: cliExpoApps(options),
    pulumiProjects: cliList(options.pulumiProject),
    pulumiStacks: cliList(options.pulumiStack),
    pulumiOverwrite: options.pulumiOverwrite,
    upgradeNext: Boolean(options.upgradeNext),
    allowUnsupportedNext: Boolean(options.allowUnsupportedNext),
  })

  const adapters = listAdapters()
  const selected = await p.multiselect({
    message: "Select services to provision",
    options: adapters.map((a) => ({
      value: a.id,
      label: a.id === "brevo"
        ? `${a.name} (${a.category}, unlimited domains)`
        : `${a.name} (${a.category})`,
    })),
    required: true,
  })
  if (p.isCancel(selected)) {
    p.cancel("Cancelled.")
    process.exit(0)
  }

  const services: Record<string, unknown> = {}
  const nativeOnly = Boolean(selection.expoApps?.length) && !selection.nextApps?.length
  const tokens: MasterTokens = {}

  for (const id of selected as ServiceId[]) {
    const adapter = adapters.find((a) => a.id === id)
    if (!adapter) {
      continue
    }
    p.log.step(`Configure ${adapter.name}`)

    const hint = TOKEN_HINTS[id]
    const promptToken = async (): Promise<string> => {
      const token = await p.password({
        message: hint
          ? `${adapter.name} token (${hint})`
          : `${adapter.name} master / org API token`,
        validate: (v) => (v && v.length > 0 ? undefined : "Required"),
      })
      if (p.isCancel(token)) {
        p.cancel("Cancelled.")
        process.exit(0)
      }
      return token
    }

    if (adapter.promptTokenBeforeOptions) {
      const token = await promptToken()
      tokens[id] = token
      const serviceConfig = await adapter.promptOptions({ masterToken: token, nativeOnly })
      services[id] = serviceConfig
      continue
    }

    const serviceConfig = await adapter.promptOptions({ nativeOnly })
    services[id] = serviceConfig
    if (id === "s3"
      && typeof serviceConfig === "object"
      && serviceConfig !== null
      && "setupAuthMode" in serviceConfig
      && serviceConfig.setupAuthMode !== "accessKey") {
      continue
    }
    if (id === "vercel-analytics") {
      continue
    }
    tokens[id] = adapter.promptMasterToken
      ? await adapter.promptMasterToken(serviceConfig)
      : await promptToken()
  }

  const walkthrough =
    options.walkthrough
    ?? await confirmPrompt("Run post-implementation live walkthrough?", true)

  const injectTestHarness =
    options.injectTestHarness
    ?? await confirmPrompt(
      "Add a self-contained platform test harness (proof pages, no extra npm deps)?",
      true,
    )

  return {
    targetDir,
    services: services as ServicesConfig,
    tokens,
    options: {
      dryRun: Boolean(options.dryRun),
      skipValidation: Boolean(options.skipValidation),
      walkthrough,
      injectTestHarness,
      packageManager: undefined,
      nextApps: selection.nextApps,
      expoApps: selection.expoApps,
      pulumiProjects: selection.pulumiProjects,
      pulumiStacks: selection.pulumiStacks,
      pulumiOverwrite: selection.pulumiOverwrite,
      upgradeNext: false,
      allowUnsupportedNext: selection.allowUnsupportedNext,
    },
  }
}

/**
 * Shows a yes/no confirm prompt and exits cleanly if the user cancels.
 *
 * @param message - Confirm prompt text.
 * @param initialValue - Default selection.
 * @returns True when the user confirms.
 */
async function confirmPrompt(
  message: string,
  initialValue: boolean,
): Promise<boolean> {
  const result = await p.confirm({ message, initialValue })
  if (p.isCancel(result)) {
    p.cancel("Cancelled.")
    process.exit(0)
  }
  return Boolean(result)
}

/**
 * App selection flags shared by interactive discovery and version policy prompts.
 */
interface AppFlagInput {
  nextApps?: string[]
  expoApps?: string[]
  pulumiProjects?: string[]
  pulumiStacks?: string[]
  pulumiOverwrite?: boolean
  upgradeNext: boolean
  allowUnsupportedNext: boolean
}

/**
 * Apps chosen for this run, as paths relative to the target directory.
 */
interface AppSelection {
  nextApps?: string[]
  expoApps?: string[]
  pulumiProjects?: string[]
  pulumiStacks?: string[]
  pulumiOverwrite?: boolean
  allowUnsupportedNext: boolean
}

/**
 * Returns a repeatable flag's values, or undefined when it was not passed.
 *
 * @param values - Values Commander collected.
 */
function cliList(values: string[] | undefined): string[] | undefined {
  return values?.length ? values : undefined
}

/**
 * Returns `--next-app` paths from CLI options, or undefined when none were passed.
 *
 * @param options - Parsed CLI options.
 */
function cliNextApps(options: CliOptions): string[] | undefined {
  return cliList(options.nextApp)
}

/**
 * Returns `--expo-app` paths from CLI options, or undefined when none were passed.
 *
 * @param options - Parsed CLI options.
 */
function cliExpoApps(options: CliOptions): string[] | undefined {
  return cliList(options.expoApp)
}

/**
 * Exits cleanly when a prompt was cancelled, otherwise returns its value.
 */
function answered<T>(result: T | symbol): T {
  if (p.isCancel(result)) {
    p.cancel("Cancelled.")
    process.exit(0)
  }
  return result as T
}

/**
 * Asks which stacks of each chosen Pulumi project to configure and whether
 * existing values may be replaced.
 */
async function promptPulumiStacks(
  projects: PulumiProject[],
  flags: AppFlagInput,
): Promise<Pick<AppSelection, "pulumiStacks" | "pulumiOverwrite">> {
  if (projects.length === 0) {
    return {}
  }
  let stacks = flags.pulumiStacks
  if (!stacks) {
    const names = (projects[0]?.stacks ?? []).filter((name) =>
      projects.every((project) => project.stacks.includes(name)))
    if (names.length === 0) {
      throw new Error(
        "The selected Pulumi projects share no stack file. Configure them one at a time, "
        + "or run `pulumi stack init` first.",
      )
    }
    stacks = answered(await p.multiselect({
      message: "Select Pulumi stacks to configure (provisioned values are usually development keys)",
      options: names.map((name) => ({ value: name, label: name })),
      initialValues: names.filter((name) => name === "dev"),
      required: true,
    }))
  }
  const pulumiOverwrite = flags.pulumiOverwrite
    ?? await confirmPrompt("Replace Pulumi config values that are already set?", false)
  return { pulumiStacks: stacks, pulumiOverwrite }
}

/**
 * Detects Next.js apps, Expo apps, and Pulumi projects and asks which to configure. When none are found,
 * asks which folder to bootstrap anyway.
 */
async function promptAppSelection(
  targetDir: string,
  flags: AppFlagInput,
): Promise<AppSelection> {
  if (flags.nextApps || flags.expoApps || flags.pulumiProjects) {
    const wanted = new Set((flags.nextApps ?? []).map((value) => resolve(targetDir, value)))
    const selection = await applyNextVersionPolicy(
      targetDir,
      detectApps(targetDir).next.filter((app) => wanted.has(app.rootDir)),
      flags,
      flags.nextApps,
      flags.expoApps,
    )
    return {
      ...selection,
      pulumiProjects: flags.pulumiProjects,
      ...await promptPulumiStacks(
        resolvePulumiProjects(targetDir, flags.pulumiProjects),
        flags,
      ),
    }
  }

  let detected = detectApps(targetDir)
  let prefix = "."
  if (isEmpty(detected)) {
    p.log.warn("No Next.js, Expo, React Native, or Pulumi project found.")
    const folder = answered(await p.text({
      message: "Folder to bootstrap anyway (relative to the target directory)",
      initialValue: ".",
      validate: (value) =>
        value && existsSync(resolve(targetDir, value)) ? undefined : "Folder does not exist",
    }))
    prefix = presetRelative(targetDir, folder)
    detected = detectApps(resolve(targetDir, prefix))
    if (isEmpty(detected)) {
      const framework = answered(await p.select({
        message: `Set ${prefix} up as`,
        options: [
          { value: "next", label: "Next.js app" },
          { value: "expo", label: "Expo / React Native app" },
        ],
      }))
      return {
        ...(framework === "next" ? { nextApps: [prefix] } : { expoApps: [prefix] }),
        allowUnsupportedNext: flags.allowUnsupportedNext,
      }
    }
  }

  const chosen = await selectDetectedApps(detected)
  const place = (rootDir: string): string => presetRelative(targetDir, rootDir)
  const nextPaths = chosen.next.map((app) => place(app.rootDir))
  const expoPaths = chosen.expo.map((app) => place(app.rootDir))
  const pulumiPaths = chosen.pulumi.map((project) => place(project.rootDir))
  const onlyInfra = nextPaths.length === 0 && expoPaths.length === 0
  const selection = await applyNextVersionPolicy(
    targetDir,
    chosen.next,
    flags,
    onlyInfra ? [] : nextPaths.length > 0 ? nextPaths : undefined,
    onlyInfra ? [] : expoPaths.length > 0 ? expoPaths : undefined,
  )
  return {
    ...selection,
    ...(pulumiPaths.length > 0 ? { pulumiProjects: pulumiPaths } : {}),
    ...await promptPulumiStacks(chosen.pulumi, flags),
  }
}

/**
 * Whether detection found nothing to configure.
 */
function isEmpty(detected: DetectedApps): boolean {
  return detected.next.length + detected.expo.length + detected.pulumi.length === 0
}

/**
 * Confirms a single detected target or shows one multiselect across all of them.
 */
async function selectDetectedApps(detected: DetectedApps): Promise<DetectedApps> {
  for (const app of detected.next) {
    p.log.info(describeNextAppDetail(app))
  }
  const choices = [
    ...detected.next.map((app) => ({
      value: `next:${app.relativeRoot}`,
      label: `Next.js  ${describeNextApp(app)}`,
    })),
    ...detected.expo.map((app) => ({
      value: `expo:${app.relativeRoot}`,
      label: `Expo     ${describeExpoApp(app)}`,
    })),
    ...detected.pulumi.map((project) => ({
      value: `pulumi:${project.relativeRoot}`,
      label: `Pulumi   ${describePulumiProject(project)}`,
    })),
  ]
  const [only] = choices
  if (choices.length === 1 && only) {
    if (!await confirmPrompt(`Configure ${only.label}?`, true)) {
      p.cancel("Cancelled.")
      process.exit(0)
    }
    return detected
  }
  const picked = new Set(answered(await p.multiselect({
    message: "Select apps and infrastructure to configure",
    options: choices,
    initialValues: choices.map((choice) => choice.value),
    required: true,
  })))
  return {
    next: detected.next.filter((app) => picked.has(`next:${app.relativeRoot}`)),
    expo: detected.expo.filter((app) => picked.has(`expo:${app.relativeRoot}`)),
    pulumi: detected.pulumi.filter((project) => picked.has(`pulumi:${project.relativeRoot}`)),
  }
}

/**
 * Runs the Next.js version policy for the chosen Next apps.
 */
async function applyNextVersionPolicy(
  targetDir: string,
  apps: NextAppProject[],
  flags: AppFlagInput,
  nextApps: string[] | undefined,
  expoApps: string[] | undefined,
): Promise<AppSelection> {
  let allowUnsupportedNext = flags.allowUnsupportedNext
  for (const app of apps) {
    const allowed = await resolveNextAppVersion(targetDir, app, flags, allowUnsupportedNext)
    if (allowed) {
      allowUnsupportedNext = true
    }
  }
  return { nextApps, expoApps, allowUnsupportedNext }
}

/**
 * Normalizes an app path to a POSIX-style path relative to the scan root.
 *
 * @param targetDir - Scan root (usually `--dir`).
 * @param value - Absolute or relative app path from flags or prompts.
 */
function presetRelative(targetDir: string, value: string): string {
  const absolute = resolve(targetDir, value)
  const rel = relative(targetDir, absolute)
  if (rel === "") {
    return "."
  }
  return rel.split(sep).join("/")
}

/**
 * Enforces Next.js version policy for one app (continue, upgrade, allow, or ask).
 *
 * @param scanRoot - Root used when re-inspecting the app after an upgrade.
 * @param app - Discovered Next.js project.
 * @param flags - Upgrade / allow-unsupported flags from the CLI.
 * @param alreadyAllowed - Whether an earlier app already opted into unsupported.
 * @returns True when the user allows an unsupported version for this run.
 */
async function resolveNextAppVersion(
  scanRoot: string,
  app: NextAppProject,
  flags: AppFlagInput,
  alreadyAllowed: boolean,
): Promise<boolean> {
  const action = nextVersionAction(app.versionSupport, {
    upgradeNext: flags.upgradeNext,
    allowUnsupportedNext: alreadyAllowed || flags.allowUnsupportedNext,
  })
  if (action === "continue") {
    return false
  }
  if (action === "allow") {
    p.log.warn(unsupportedNextMessage(app))
    return true
  }
  if (action === "upgrade") {
    return upgradeNextAppOrAllow(scanRoot, app)
  }
  if (action === "ask-upgrade") {
    const invocation = nextUpgradeInvocation(detectPackageManager(app.rootDir))
    p.log.info(
      `Official upgrade: ${invocation.command} ${invocation.args.join(" ")}. `
      + "It updates Next.js, React, and React DOM and applies official codemods, including middleware.ts to proxy.ts on Next.js 16.",
    )
    const choice = await p.select({
      message: unsupportedNextMessage(app),
      options: [
        {
          value: "upgrade",
          label: "Upgrade with the official Next.js codemod, then continue",
        },
        {
          value: "continue",
          label: "Continue on this Next.js version",
        },
      ],
    })
    if (p.isCancel(choice) || typeof choice !== "string") {
      p.cancel("Cancelled.")
      process.exit(0)
    }
    if (choice === "upgrade") {
      return upgradeNextAppOrAllow(scanRoot, app)
    }
    return true
  }

  const proceed = await confirmPrompt(
    `${unsupportedNextMessage(app)} Continue anyway?`,
    false,
  )
  if (!proceed) {
    p.cancel("Cancelled.")
    process.exit(0)
  }
  return true
}

/**
 * Runs the official Next.js upgrade codemod, or asks to continue on failure.
 *
 * @param scanRoot - Root used when re-inspecting the app after upgrade.
 * @param app - Next.js project to upgrade.
 * @returns True when continuing on an unsupported version after upgrade/skip.
 */
async function upgradeNextAppOrAllow(
  scanRoot: string,
  app: NextAppProject,
): Promise<boolean> {
  const manager = detectPackageManager(app.rootDir)
  try {
    await runNextUpgrade(app.rootDir, manager)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    p.log.error(`Next.js upgrade failed: ${message}`)
    const proceed = await confirmPrompt("Continue on the current Next.js version?", false)
    if (!proceed) {
      p.cancel("Cancelled.")
      process.exit(0)
    }
    return true
  }

  const refreshed = inspectNextApp(app.rootDir, scanRoot)
  if (
    !refreshed
    || refreshed.versionSupport === "supported"
    || refreshed.versionSupport === "unknown"
  ) {
    p.log.success(
      `Next.js is now ${refreshed?.nextVersion ?? "updated"} in ${app.relativeRoot}`,
    )
    return false
  }
  p.log.warn(unsupportedNextMessage(refreshed))
  const proceed = await confirmPrompt("Continue on this Next.js version?", false)
  if (!proceed) {
    p.cancel("Cancelled.")
    process.exit(0)
  }
  return true
}

/**
 * Asks how to write bootstrap.config.json when a previous file already exists.
 */
async function promptConfigSaveMode(configPath: string): Promise<BootstrapConfigSaveMode> {
  if (!existsSync(configPath)) {
    return "replace"
  }
  const result = await p.select({
    message: "How should bootstrap.config.json be updated?",
    options: [
      {
        value: "merge",
        label: "Merge this run (keep other services already in the file)",
      },
      {
        value: "replace",
        label: "Replace services with this run's selection only",
      },
    ],
    initialValue: "merge",
  })
  if (p.isCancel(result)) {
    p.cancel("Cancelled.")
    process.exit(0)
  }
  return result === "replace" ? "replace" : "merge"
}

/**
 * Loads and validates bootstrap.config.json, overlaying CLI flag overrides.
 *
 * @param configPath - Absolute path to the config file.
 * @param options - CLI flags that override matching config options.
 * @returns Parsed BootstrapConfig with resolved targetDir and option overlays.
 */
function loadConfigFromFile(
  configPath: string,
  options: CliOptions,
): BootstrapConfig {
  const raw = JSON.parse(readFileSync(configPath, "utf8")) as unknown
  const parsed = parseBootstrapConfig(raw)

  return {
    ...parsed,
    targetDir: resolve(options.dir ?? parsed.targetDir),
    options: {
      ...parsed.options,
      dryRun: options.dryRun ?? parsed.options.dryRun,
      skipValidation: options.skipValidation ?? parsed.options.skipValidation,
      walkthrough: options.walkthrough ?? parsed.options.walkthrough,
      injectTestHarness: options.injectTestHarness ?? parsed.options.injectTestHarness,
      nextApps: cliNextApps(options) ?? parsed.options.nextApps,
      expoApps: cliExpoApps(options) ?? parsed.options.expoApps,
      pulumiProjects: cliList(options.pulumiProject) ?? parsed.options.pulumiProjects,
      pulumiStacks: cliList(options.pulumiStack) ?? parsed.options.pulumiStacks,
      pulumiOverwrite: options.pulumiOverwrite ?? parsed.options.pulumiOverwrite,
      upgradeNext: options.upgradeNext ?? parsed.options.upgradeNext,
      allowUnsupportedNext: options.allowUnsupportedNext ?? parsed.options.allowUnsupportedNext,
    },
  }
}

/**
 * Interactively offers to persist bootstrap.config.json and .env.bootstrap after a run.
 *
 * @param config - Config used for the completed run.
 * @param secretsByService - Provisioned secrets keyed by service id.
 * @param interactive - When false, skips all save prompts.
 * @param outcomes - Per-service stage outcomes used when writing .env.bootstrap notes.
 */
async function maybeSaveConfig(
  config: BootstrapConfig,
  secretsByService: Record<string, Record<string, unknown>>,
  interactive: boolean,
  outcomes: Array<{ service: string; stage: string; success: boolean; details: string }> = [],
): Promise<void> {
  if (!interactive) {
    return
  }

  const shouldSave = await confirmPrompt(
    "Save configuration to bootstrap.config.json?",
    true,
  )
  if (!shouldSave) {
    return
  }

  const includeTokens = await confirmPrompt(
    "Include master tokens in bootstrap.config.json? (otherwise write .env.bootstrap)",
    false,
  )

  const configPath = resolve(config.targetDir, "bootstrap.config.json")
  const saveMode = await promptConfigSaveMode(configPath)
  const persistedTokens = config.tokens
    ? Object.fromEntries(
      Object.entries(config.tokens).filter(([service]) => service !== "algolia"),
    ) as MasterTokens
    : undefined
  const persistedConfig = { ...config, tokens: persistedTokens }
  saveBootstrapConfig(configPath, persistedConfig, includeTokens, saveMode)

  const secretsPath = resolve(config.targetDir, ".env.bootstrap")
  saveBootstrapSecrets(secretsPath, secretsByService, {
    tokens: includeTokens ? undefined : persistedTokens,
    outcomes: outcomes.map((o) => ({
      service: o.service as ServiceId,
      stage: o.stage as "provision" | "inject" | "validate" | "walkthrough",
      success: o.success,
      details: o.details,
    })),
  })

  console.log("")
  logger.info("Re-run non-interactively with:")
  console.log(
    pc.bold(
      "  npx @crossingcontour/bootstrap-cli --config ./bootstrap.config.json --non-interactive",
    ),
  )
  console.log("")
}

/**
 * CLI entrypoint: parses argv, loads config, and runs the bootstrap runner.
 *
 * @param argv - Process argv including node and script path; defaults to process.argv.
 */
export async function main(argv = process.argv): Promise<void> {
  const installResult = await ensureInstalledCommandName(argv)
  if (installResult.renamed) {
    return
  }

  const program = new Command()

  program
    .name(invokedCommandName(argv))
    .description(
      "Provision, configure, test, and validate third-party developer service integrations",
    )
    .version(readCliVersion(), "-v, --version", "Show the installed version")
    .helpOption("-h, --help", "Show usage information")
    .addHelpText("after", "\n  -V                      Show the installed version")
    .exitOverride()
    .option("-c, --config <path>", "Path to bootstrap.config.json")
    .option("--non-interactive", "Run without prompts (requires --config)")
    .option("--dir <path>", "Target application directory")
    .option("--dry-run", "Skip provisioning, installs, and mutations")
    .option("--skip-validation", "Skip post-provision validation")
    .option("--walkthrough", "Show live post-implementation walkthrough")
    .option(
      "--inject-test-harness",
      "Inject self-contained platform test harness pages (no extra npm deps)",
    )
    .option(
      "--next-app <path>",
      "Next.js app directory relative to --dir. Repeat once per app in a monorepo.",
      (value: string, previous: string[]) => {
        previous.push(value)
        return previous
      },
      [] as string[],
    )
    .option(
      "--expo-app <path>",
      "Expo or React Native app directory relative to --dir. Repeat once per app.",
      (value: string, previous: string[]) => {
        previous.push(value)
        return previous
      },
      [] as string[],
    )
    .option(
      "--pulumi-project <path>",
      "Pulumi project directory relative to --dir. Repeat once per project.",
      (value: string, previous: string[]) => {
        previous.push(value)
        return previous
      },
      [] as string[],
    )
    .option(
      "--pulumi-stack <name>",
      "Pulumi stack to configure (default dev). Repeat once per stack.",
      (value: string, previous: string[]) => {
        previous.push(value)
        return previous
      },
      [] as string[],
    )
    .option("--pulumi-overwrite", "Replace Pulumi config values that are already set")
    .option(
      "--upgrade-next",
      "When Next.js is older than 15, run @next/codemod upgrade latest before injecting",
    )
    .option(
      "--allow-unsupported-next",
      "Continue when Next.js is outside 15.x-16.x",
    )
    .option("--infra", "Scaffold infrastructure using config defaults")
    .action(async (opts: CliOptions) => {
      try {
        const nonInteractive = Boolean(opts.nonInteractive || opts.config)
        let config: BootstrapConfig

        if (nonInteractive) {
          if (!opts.config) {
            throw new Error("--non-interactive requires --config <path>")
          }
          config = loadConfigFromFile(resolve(opts.config), opts)
          const tokenlessOnly = Object.entries(config.services).every(([id, service]) => {
            if (!service || service.enabled === false) {
              return true
            }
            if (id === "clerk" || id === "neon" || id === "better-auth"
              || id === "vercel-analytics") {
              return true
            }
            return id === "s3"
              && "setupAuthMode" in service
              && service.setupAuthMode !== "accessKey"
          })
          if (!tokenlessOnly && (!config.tokens || Object.keys(config.tokens).length === 0)) {
            throw new Error(
              "Non-interactive mode requires tokens in bootstrap.config.json",
            )
          }
        } else {
          config = await promptInteractiveConfig(opts)
        }

        const effectiveConfig = opts.infra
          ? {
            ...config,
            infra: {
              iac: "pulumi" as const,
              cloud: "aws" as const,
              runtime: "serverless" as const,
              database: "auto" as const,
              ...(config.infra ?? {}),
              enabled: true,
            },
          }
          : config
        const result = await runBootstrap(effectiveConfig as BootstrapConfig)
        await maybeSaveConfig(
          effectiveConfig as BootstrapConfig,
          result.secretsByService,
          !nonInteractive,
          result.outcomes,
        )

        if (result.failed.length > 0) {
          const reasons = result.outcomes
            .filter((outcome) => !outcome.success)
            .map((outcome) => `${outcome.service} (${outcome.stage}): ${outcome.details}`)
          for (const reason of reasons) {
            logger.error(reason)
          }
          p.outro(
            pc.yellow(
              `Completed with ${result.failed.length} failed integration(s); ${result.provisioned.length} succeeded`,
            ),
          )
          process.exitCode = 1
          return
        }

        p.outro(pc.green("Bootstrap complete"))
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        logger.error(message)
        p.outro(pc.red("Bootstrap failed"))
        process.exitCode = 1
      }
    })

  try {
    await program.parseAsync(normalizeVersionArgv(argv))
  } catch (error) {
    if (error instanceof CommanderError) {
      process.exitCode = error.exitCode
      return
    }
    throw error
  }
}

/**
 * Maps `-V` to `--version` because Commander allows only one short version flag.
 *
 * @param argv - Raw process argv.
 * @returns Argv with standalone `-V` flags rewritten to `--version`.
 */
function normalizeVersionArgv(argv: readonly string[]): string[] {
  return argv.map((arg) => (arg === "-V" ? "--version" : arg))
}

if (isDirectRun(import.meta.url, process.argv[1])) {
  void main()
}
