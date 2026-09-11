import { existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"

import * as p from "@clack/prompts"
import { Command } from "commander"
import pc from "picocolors"

import { listAdapters } from "./adapters/index.js"
import {
  type BootstrapConfig,
  type MasterTokens,
  parseBootstrapConfig,
  type ServiceId,
  type ServicesConfig,
} from "./config/schema.js"
import {
  type BootstrapConfigSaveMode,
  runBootstrap,
  saveBootstrapConfig,
  saveBootstrapSecrets,
} from "./engine/runner.js"
import { logger } from "./ui/logger.js"

interface CliOptions {
  config?: string
  nonInteractive?: boolean
  dir?: string
  dryRun?: boolean
  skipValidation?: boolean
  walkthrough?: boolean
  injectTestHarness?: boolean
}

const TOKEN_HINTS: Partial<Record<ServiceId, string>> = {
  sentry: "User/Org Auth Token with project:read (project:write to create)",
  posthog: "Personal API Key (phx_…), not project key phc_…",
  resend: "Resend API key (re_…)",
  brevo: "Brevo API key (xkeysib-…) from SMTP & API → API keys",
  twilio: "Twilio Auth Token from Console → Account → API keys & tokens",
  telnyx: "Telnyx API v2 key (KEY…) from Portal → Auth → API Keys",
  betterstack: "Better Stack Global API token (Uptime + Telemetry + Errors)",
  turso: "Turso API token",
  grafana: "Grafana.com Cloud API token (stacks:read, accesspolicies:write)",
  newrelic: "User API key to create an ingest key, or an ingest license key in existing mode",
}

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
      const serviceConfig = await adapter.promptOptions({ masterToken: token })
      services[id] = serviceConfig
      continue
    }

    const serviceConfig = await adapter.promptOptions()
    services[id] = serviceConfig
    tokens[id] = await promptToken()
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
    targetDir: resolve(String(targetDirResult)),
    services: services as ServicesConfig,
    tokens,
    options: {
      dryRun: Boolean(options.dryRun),
      skipValidation: Boolean(options.skipValidation),
      walkthrough,
      injectTestHarness,
      packageManager: undefined,
    },
  }
}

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
    },
  }
}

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
  saveBootstrapConfig(configPath, config, includeTokens, saveMode)

  const secretsPath = resolve(config.targetDir, ".env.bootstrap")
  saveBootstrapSecrets(secretsPath, secretsByService, {
    tokens: includeTokens ? undefined : config.tokens,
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
      "  npx @org/bootstrap-cli --config ./bootstrap.config.json --non-interactive",
    ),
  )
  console.log("")
}

export async function main(argv = process.argv): Promise<void> {
  const program = new Command()

  program
    .name("bootstrap-cli")
    .description(
      "Provision, configure, test, and validate third-party developer service integrations",
    )
    .version("0.1.0")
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
    .action(async (opts: CliOptions) => {
      try {
        const nonInteractive = Boolean(opts.nonInteractive || opts.config)
        let config: BootstrapConfig

        if (nonInteractive) {
          if (!opts.config) {
            throw new Error("--non-interactive requires --config <path>")
          }
          config = loadConfigFromFile(resolve(opts.config), opts)
          if (!config.tokens || Object.keys(config.tokens).length === 0) {
            throw new Error(
              "Non-interactive mode requires tokens in bootstrap.config.json",
            )
          }
        } else {
          config = await promptInteractiveConfig(opts)
        }

        const result = await runBootstrap(config)
        await maybeSaveConfig(
          config,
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

  await program.parseAsync(argv)
}

const isDirectRun =
  process.argv[1] !== undefined
  && import.meta.url === pathToFileURL(process.argv[1]).href

if (isDirectRun) {
  void main()
}
