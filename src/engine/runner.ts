import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { relative, resolve, sep } from "node:path"

import {
  ADAPTERS,
  getAdapter,
  getEnabledServiceIds,
} from "../adapters/index.js"
import {
  type BootstrapConfig,
  type MasterTokens,
  parseBootstrapConfig,
  type ServiceId,
  type ServicesConfig,
} from "../config/schema.js"
import { logger } from "../ui/logger.js"
import { renderWalkthrough } from "../ui/walkthrough.js"
import { detectApps, resolveAppPlan, resolvePulumiProjects } from "./app-plan.js"
import { describeExpoApp } from "./expo/discover.js"
import { injectExpoApp } from "./expo/inject.js"
import { scaffoldInfrastructure } from "./infra-scaffold.js"
import { installPackages } from "./installer.js"
import {
  describeNextApp,
  enforceNextVersionPolicy,
} from "./next-app.js"
import { assertPulumiStacks, configurePulumiProject } from "./pulumi/configure.js"
import { describePulumiProject } from "./pulumi/discover.js"
import { toPulumiValues } from "./pulumi/values.js"
import { stageServices } from "./stage.js"
import { injectStartupChecks } from "./startup-checks.js"
import { injectTestHarness } from "./test-harness.js"

/**
 * Named stages executed for each enabled service adapter.
 */
export type IntegrationStage =
  | "provision"
  | "inject"
  | "validate"
  | "walkthrough"

/**
 * Per-service result for one bootstrap run.
 */
export interface IntegrationOutcome {
  service: ServiceId
  stage: IntegrationStage
  success: boolean
  details: string
}

/**
 * Aggregate result returned by runBootstrap.
 */
export interface RunnerResult {
  provisioned: ServiceId[]
  failed: ServiceId[]
  outcomes: IntegrationOutcome[]
  validation: Array<{ service: ServiceId; success: boolean; details: string }>
  secretsByService: Record<string, Record<string, unknown>>
}

/**
 * Error message.
 */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function packagesForService(
  id: ServiceId,
  packages: string[],
  config: Record<string, unknown>,
): string[] {
  if (id !== "vercel-analytics") {
    return packages
  }
  return packages.filter((name) =>
    (name === "@vercel/analytics" && config.analytics !== false)
      || (name === "@vercel/speed-insights" && config.speedInsights !== false))
}

/**
 * Injects ion label into the target app.
 */
function injectionLabel(scanRoot: string, root: string): string {
  const rel = relative(scanRoot, root)
  if (rel === "") {
    return "."
  }
  return rel.split(sep).join("/")
}

/**
 * Orchestrates provision → inject → validate → walkthrough for enabled services.
 * Failures are recorded per service; remaining services continue.
 */
export async function runBootstrap(
  config: BootstrapConfig,
): Promise<RunnerResult> {
  const enabled = getEnabledServiceIds(config.services)
  if (enabled.length === 0 && !config.infra?.enabled) {
    throw new Error("No services enabled in configuration")
  }

  const dryRun = config.options.dryRun
  const skipValidation = config.options.skipValidation
  const targetDir = resolve(config.targetDir)
  const tokens = config.tokens ?? {}
  const plan = resolveAppPlan(targetDir, config.options)
  const nextApps = await enforceNextVersionPolicy(targetDir, plan.apps, config.options)
  const injectionRoots = nextApps.length > 0
    ? nextApps.map((app) => app.rootDir)
    : plan.nextRoots
  const expoApps = plan.expoApps
  const pulumiProjects = resolvePulumiProjects(targetDir, config.options.pulumiProjects)
  const pulumiStacks = config.options.pulumiStacks ?? ["dev"]
  for (const project of pulumiProjects) {
    assertPulumiStacks(project, pulumiStacks)
  }
  const allRoots = [...injectionRoots, ...expoApps.map((app) => app.rootDir)]

  logger.step(1, 5, `Target directory: ${targetDir}`)
  logger.step(1, 5, `Services: ${enabled.join(", ")}`)
  for (const app of expoApps) {
    logger.info(describeExpoApp(app))
  }
  for (const project of pulumiProjects) {
    logger.info(describePulumiProject(project))
  }
  if (!config.options.pulumiProjects) {
    for (const project of detectApps(targetDir).pulumi) {
      logger.info(
        `Found Pulumi project ${project.name}; pass --pulumi-project ${project.relativeRoot} to set its stack config`,
      )
    }
  }
  if (nextApps.length === 0) {
    if (injectionRoots.length > 0) {
      logger.info("No Next.js app detected; writing files in the target directory")
    }
  } else {
    for (const app of nextApps) {
      logger.info(describeNextApp(app))
      for (const warning of app.warnings) {
        logger.warn(warning)
      }
    }
  }

  const secretsByService: Record<string, Record<string, unknown>> = {}
  const packages: string[] = []
  const outcomes: IntegrationOutcome[] = []
  const provisioned: ServiceId[] = []
  const failed = new Set<ServiceId>()

  function recordFailure(
    id: ServiceId,
    name: string,
    stage: IntegrationStage,
    details: string,
  ): void {
    failed.add(id)
    outcomes.push({ service: id, stage, success: false, details })
    logger.error(`${name} ${stage} failed: ${details}`)
    logger.warn("Continuing with remaining integrations…")
  }

  function recordSuccess(
    id: ServiceId,
    stage: IntegrationStage,
    details: string,
  ): void {
    outcomes.push({ service: id, stage, success: true, details })
  }

  logger.step(2, 5, "Provisioning resources…")
  for (const id of enabled) {
    const adapter = getAdapter(id)
    const serviceConfig = config.services[id]
    if (!serviceConfig) {
      recordFailure(id, id, "provision", "Service config missing from bootstrap config")
      continue
    }

    const token = tokens[id]
    const allowsTokenlessProvisioning =
      (id === "clerk"
        && "mode" in serviceConfig
        && serviceConfig.mode === "create")
      || (id === "neon"
        && "connectionString" in serviceConfig
        && typeof serviceConfig.connectionString === "string")
      || id === "better-auth"
      || (id === "s3"
        && "setupAuthMode" in serviceConfig
        && serviceConfig.setupAuthMode !== "accessKey")
      || id === "vercel-analytics"
    if (!token && !allowsTokenlessProvisioning) {
      recordFailure(id, adapter.name, "provision", `Missing master token for service "${id}"`)
      continue
    }

    if (dryRun) {
      logger.info(`[dry-run] Would provision ${adapter.name}`)
      secretsByService[id] = { dryRun: true }
      packages.push(...packagesForService(id, adapter.packages, serviceConfig as Record<string, unknown>))
      provisioned.push(id)
      recordSuccess(id, "provision", "dry-run skipped live provisioning")
      continue
    }

    try {
      const secrets = await adapter.provision(serviceConfig, token ?? "")
      secretsByService[id] = secrets as Record<string, unknown>
      packages.push(...packagesForService(id, adapter.packages, serviceConfig as Record<string, unknown>))
      provisioned.push(id)
      recordSuccess(id, "provision", "Provisioned successfully")
      logger.success(`Provisioned ${adapter.name}`)
    } catch (error) {
      recordFailure(id, adapter.name, "provision", errorMessage(error))
    }
  }

  logger.step(3, 5, "Installing dependencies and injecting code…")
  for (const root of injectionRoots) {
    const label = injectionLabel(targetDir, root)
    try {
      await installPackages(
        root,
        packages,
        config.options.packageManager,
        dryRun,
      )
    } catch (error) {
      logger.error(`Dependency install failed in ${label}: ${errorMessage(error)}`)
      logger.warn("Continuing with code injection for provisioned services…")
    }
  }

  for (const id of enabled) {
    if (failed.has(id) && !secretsByService[id]) {
      continue
    }
    const adapter = getAdapter(id)
    const serviceConfig = config.services[id]
    const secrets = secretsByService[id]
    if (!serviceConfig || !secrets) {
      continue
    }
    if (dryRun) {
      const labels = allRoots.map((root) => injectionLabel(targetDir, root)).join(", ")
      logger.info(`[dry-run] Would inject code for ${adapter.name} into ${labels}`)
      recordSuccess(id, "inject", "dry-run skipped code injection")
      continue
    }
    if (injectionRoots.length === 0) {
      continue
    }
    try {
      for (const root of injectionRoots) {
        await adapter.injectCode(root, secrets, serviceConfig)
      }
      const injected = injectionRoots.length === 1
        ? "Injected into codebase"
        : `Injected into ${injectionRoots.length} Next.js apps`
      recordSuccess(id, "inject", injected)
      logger.success(`Injected ${adapter.name} into codebase`)
    } catch (error) {
      recordFailure(id, adapter.name, "inject", errorMessage(error))
    }
  }

  if (expoApps.length > 0 && !dryRun) {
    const ready = enabled.flatMap((id) => {
      const serviceConfig = config.services[id]
      const secrets = secretsByService[id]
      return serviceConfig && secrets
        ? [{ id, adapter: getAdapter(id), config: serviceConfig, secrets }]
        : []
    })
    for (const app of expoApps) {
      let failures: Partial<Record<ServiceId, string>>
      try {
        failures = await injectExpoApp(app, ready, {
          scanRoot: targetDir,
          packageManager: config.options.packageManager,
          testHarness: config.options.injectTestHarness,
        })
      } catch (error) {
        failures = Object.fromEntries(ready.map((service) => [service.id, errorMessage(error)]))
      }
      for (const service of ready) {
        const failure = failures[service.id]
        if (failure) {
          recordFailure(service.id, service.adapter.name, "inject", failure)
        } else {
          recordSuccess(service.id, "inject", `Injected into ${injectionLabel(targetDir, app.rootDir)}`)
        }
      }
    }
  }

  if (pulumiProjects.length > 0) {
    if (dryRun) {
      for (const project of pulumiProjects) {
        logger.info(`[dry-run] Would set config on stack(s) ${pulumiStacks.join(", ")} of ${project.name}`)
      }
    } else {
      const ready = enabled.flatMap((id) => {
        const serviceConfig = config.services[id]
        const secrets = secretsByService[id]
        return serviceConfig && secrets
          ? [{ id, adapter: getAdapter(id), config: serviceConfig, secrets }]
          : []
      })
      const staged = await stageServices(ready)
      for (const service of ready) {
        const failure = staged.failures[service.id]
        if (failure) {
          recordFailure(service.id, service.adapter.name, "inject", failure)
        }
      }
      const configured = ready.filter((service) => !staged.failures[service.id])
      const values = toPulumiValues(staged.env)
      const errors: string[] = []
      for (const project of pulumiProjects) {
        try {
          await configurePulumiProject(project, values, {
            stacks: pulumiStacks,
            overwrite: Boolean(config.options.pulumiOverwrite),
          })
        } catch (error) {
          errors.push(`${project.relativeRoot}: ${errorMessage(error)}`)
        }
      }
      for (const service of configured) {
        if (errors.length > 0) {
          recordFailure(service.id, service.adapter.name, "inject", errors.join("; "))
        } else {
          recordSuccess(service.id, "inject", `Configured ${pulumiProjects.map((item) => item.name).join(", ")}`)
        }
      }
    }
  }

  if (dryRun) {
    const labels = allRoots.map((root) => injectionLabel(targetDir, root)).join(", ")
    logger.info(`[dry-run] Would inject startup connectivity checks into ${labels}`)
  } else {
    const checkPlatforms = enabled.filter((id) => Boolean(secretsByService[id]))
    if (checkPlatforms.length > 0) {
      for (const root of injectionRoots) {
        try {
          await injectStartupChecks(root, checkPlatforms)
        } catch (error) {
          logger.warn(
            `Startup checks inject failed in ${injectionLabel(targetDir, root)}: ${errorMessage(error)}`,
          )
        }
      }
    }
  }

  if (config.options.injectTestHarness) {
    if (dryRun) {
      const labels = allRoots.map((root) => injectionLabel(targetDir, root)).join(", ")
      logger.info(`[dry-run] Would inject platform test harness into ${labels}`)
    } else {
      for (const root of injectionRoots) {
        try {
          await injectTestHarness(root)
        } catch (error) {
          logger.warn(
            `Test harness inject failed in ${injectionLabel(targetDir, root)}: ${errorMessage(error)}`,
          )
        }
      }
    }
  }

  const validation: RunnerResult["validation"] = []

  logger.step(4, 5, "Validating integrations…")
  if (skipValidation || dryRun) {
    logger.warn(
      dryRun
        ? "Skipping validation (dry-run)"
        : "Skipping validation (--skip-validation)",
    )
  } else {
    for (const id of enabled) {
      const adapter = getAdapter(id)
      const serviceConfig = config.services[id]
      const secrets = secretsByService[id]
      if (!serviceConfig || !secrets || failed.has(id)) {
        if (failed.has(id) && !validation.some((v) => v.service === id)) {
          const prior = outcomes.find((o) => o.service === id && !o.success)
          validation.push({
            service: id,
            success: false,
            details: prior?.details ?? `Skipped validation after ${prior?.stage ?? "earlier"} failure`,
          })
        }
        continue
      }

      try {
        const result = await adapter.validate(secrets, serviceConfig)
        validation.push({
          service: id,
          success: result.success,
          details: result.details,
        })
        if (result.success) {
          recordSuccess(id, "validate", result.details)
          logger.success(`${adapter.name}: ${result.details}`)
        } else {
          recordFailure(id, adapter.name, "validate", result.details)
        }
      } catch (error) {
        const details = errorMessage(error)
        validation.push({ service: id, success: false, details })
        recordFailure(id, adapter.name, "validate", details)
      }
    }

    logger.table(
      enabled.map((id) => {
        const row = validation.find((v) => v.service === id)
        const prior = outcomes.find((o) => o.service === id && !o.success)
        return {
          Service: id,
          Status: row?.success ? "PASS" : "FAIL",
          Details: (row?.details ?? prior?.details ?? "No result").slice(0, 60),
        }
      }),
    )
  }

  if (config.infra?.enabled && config.infra.iac === "pulumi" && pulumiProjects.length > 0) {
    logger.info("Using the existing Pulumi project instead of scaffolding infra/")
  } else if (config.infra?.enabled) {
    if (dryRun) {
      logger.info(`[dry-run] Would scaffold ${config.infra.iac} infrastructure in infra/`)
    } else {
      try {
        const files = scaffoldInfrastructure(targetDir, config)
        logger.success(`Scaffolded infrastructure: ${files.join(", ")}`)
      } catch (error) {
        logger.error(`Infrastructure scaffolding failed: ${errorMessage(error)}`)
        throw error
      }
    }
  }

  if (config.options.walkthrough && !dryRun) {
    logger.step(5, 5, "Collecting live walkthrough data…")
    const entries = []
    for (const id of enabled) {
      if (failed.has(id) || !secretsByService[id]) {
        continue
      }
      const adapter = getAdapter(id)
      const serviceConfig = config.services[id]
      const secrets = secretsByService[id]
      if (!serviceConfig || !secrets) {
        continue
      }
      try {
        const data = await adapter.getWalkthroughData(secrets, serviceConfig)
        entries.push({ service: adapter.name, data })
        recordSuccess(id, "walkthrough", "Walkthrough data collected")
      } catch (error) {
        logger.warn(
          `Walkthrough failed for ${adapter.name}: ${errorMessage(error)}`,
        )
        outcomes.push({
          service: id,
          stage: "walkthrough",
          success: false,
          details: errorMessage(error),
        })
      }
    }
    renderWalkthrough(entries)
  } else {
    logger.step(5, 5, "Walkthrough skipped")
  }

  const failedServices = [...failed]
  if (failedServices.length > 0) {
    logger.warn(
      `Finished with ${failedServices.length} failed integration(s): ${failedServices.join(", ")}`,
    )
    logger.table(
      outcomes
        .filter((o) => !o.success)
        .map((o) => ({
          Service: o.service,
          Stage: o.stage,
          Reason: o.details.slice(0, 70),
        })),
    )
  } else {
    logger.success("All selected integrations completed successfully")
  }

  return {
    provisioned,
    failed: failedServices,
    outcomes,
    validation,
    secretsByService,
  }
}

/**
 * Whether saving bootstrap.config.json replaces or merges the services block.
 */
export type BootstrapConfigSaveMode = "replace" | "merge"

/**
 * Returns whether plain object.
 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/**
 * Merges plain objects.
 */
function mergePlainObjects(
  existing: Record<string, unknown>,
  incoming: Record<string, unknown>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...existing }
  for (const [key, value] of Object.entries(incoming)) {
    if (value === undefined) {
      continue
    }
    const previous = merged[key]
    if (isPlainObject(value) && isPlainObject(previous)) {
      merged[key] = mergePlainObjects(previous, value)
      continue
    }
    merged[key] = value
  }
  return merged
}

/**
 * Merges services.
 */
function mergeServices(
  existing: ServicesConfig,
  incoming: ServicesConfig,
): ServicesConfig {
  const merged: Record<string, unknown> = { ...existing }
  for (const [id, incomingService] of Object.entries(incoming)) {
    if (!incomingService) {
      continue
    }
    const previous = merged[id]
    merged[id] = isPlainObject(previous)
      ? mergePlainObjects(previous, incomingService as Record<string, unknown>)
      : incomingService
  }
  return merged as ServicesConfig
}

/**
 * Merges tokens.
 */
function mergeTokens(
  existing: MasterTokens | undefined,
  incoming: MasterTokens | undefined,
  includeTokens: boolean,
  incomingServiceIds: ServiceId[],
): MasterTokens | undefined {
  if (includeTokens) {
    const merged = { ...existing, ...incoming }
    return Object.keys(merged).length > 0 ? merged : undefined
  }
  if (!existing) {
    return undefined
  }
  const kept: MasterTokens = { ...existing }
  for (const id of incomingServiceIds) {
    delete kept[id]
  }
  return Object.keys(kept).length > 0 ? kept : undefined
}

/**
 * Builds the config written to disk: replace this run's services, or merge into an existing file.
 */
export function buildSavedBootstrapConfig(
  incoming: BootstrapConfig,
  includeTokens: boolean,
  mode: BootstrapConfigSaveMode,
  existing?: BootstrapConfig,
): BootstrapConfig {
  const incomingServiceIds = Object.keys(incoming.services) as ServiceId[]
  if (mode === "merge" && existing) {
    return {
      targetDir: incoming.targetDir,
      services: mergeServices(existing.services, incoming.services),
      tokens: mergeTokens(
        existing.tokens,
        incoming.tokens,
        includeTokens,
        incomingServiceIds,
      ),
      options: incoming.options,
    }
  }
  return {
    ...incoming,
    tokens: includeTokens ? incoming.tokens : undefined,
  }
}

/**
 * Reads an on-disk bootstrap.config.json, or undefined if missing/invalid.
 */
export function readExistingBootstrapConfig(path: string): BootstrapConfig | undefined {
  if (!existsSync(path)) {
    return undefined
  }
  try {
    return parseBootstrapConfig(JSON.parse(readFileSync(path, "utf8")) as unknown)
  } catch (error) {
    logger.warn(
      `Could not parse existing ${path}: ${error instanceof Error ? error.message : String(error)}`,
    )
    return undefined
  }
}

/**
 * Writes a sanitized bootstrap.config.json (without ephemeral secrets).
 */
export function saveBootstrapConfig(
  path: string,
  config: BootstrapConfig,
  includeTokens: boolean,
  mode: BootstrapConfigSaveMode = "replace",
): void {
  const existing = mode === "merge" ? readExistingBootstrapConfig(path) : undefined
  const payload = buildSavedBootstrapConfig(config, includeTokens, mode, existing)
  writeFileSync(path, `${JSON.stringify(payload, null, 2)}\n`, "utf8")
  logger.success(`Saved configuration to ${path}`)
}

/**
 * Writes master tokens and provisioned secrets to a local .env.bootstrap file.
 * Failed services still get their master tokens persisted for re-runs.
 */
export function saveBootstrapSecrets(
  path: string,
  secretsByService: Record<string, Record<string, unknown>>,
  options?: {
    tokens?: MasterTokens
    outcomes?: IntegrationOutcome[]
  },
): void {
  const lines: string[] = [
    "# Generated by @crossingcontour/bootstrap-cli",
    "# Contains master tokens and any successfully provisioned resource secrets.",
    "",
  ]

  const tokens = options?.tokens ?? {}
  const tokenEntries = Object.entries(tokens).filter(
    (entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].length > 0,
  )
  if (tokenEntries.length > 0) {
    lines.push("# --- master tokens ---")
    for (const [service, token] of tokenEntries) {
      lines.push(`${service.toUpperCase()}_MASTER_TOKEN=${token}`)
    }
    lines.push("")
  }

  const failed = (options?.outcomes ?? []).filter((o) => !o.success)
  if (failed.length > 0) {
    lines.push("# --- failed integrations (not provisioned) ---")
    for (const outcome of failed) {
      lines.push(`# ${outcome.service} (${outcome.stage}): ${outcome.details.replace(/\s+/g, " ").slice(0, 160)}`)
    }
    lines.push("")
  }

  for (const [service, secrets] of Object.entries(secretsByService)) {
    lines.push(`# --- ${service} ---`)
    for (const [key, value] of Object.entries(secrets)) {
      if (typeof value === "string" || typeof value === "number") {
        const envKey = `${service.toUpperCase()}_${toEnvKey(key)}`
        lines.push(`${envKey}=${value}`)
      }
    }
    lines.push("")
  }

  writeFileSync(path, `${lines.join("\n")}\n`, "utf8")
  logger.success(`Saved secrets to ${path}`)
}

/**
 * To env key.
 */
function toEnvKey(key: string): string {
  return key
    .replace(/([a-z])([A-Z])/g, "$1_$2")
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .toUpperCase()
}

export { ADAPTERS }
