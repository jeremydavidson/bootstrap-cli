import { writeFileSync } from "node:fs"
import { resolve } from "node:path"

import {
  ADAPTERS,
  getAdapter,
  getEnabledServiceIds,
} from "../adapters/index.js"
import type { ServiceId } from "../config/schema.js"
import type { BootstrapConfig } from "../config/schema.js"
import { logger } from "../ui/logger.js"
import { renderWalkthrough } from "../ui/walkthrough.js"
import { installPackages } from "./installer.js"

export interface RunnerResult {
  provisioned: ServiceId[]
  validation: Array<{ service: ServiceId; success: boolean; details: string }>
  secretsByService: Record<string, Record<string, unknown>>
}

/**
 * Orchestrates provision → inject → validate → walkthrough for enabled services.
 */
export async function runBootstrap(
  config: BootstrapConfig,
): Promise<RunnerResult> {
  const enabled = getEnabledServiceIds(config.services)
  if (enabled.length === 0) {
    throw new Error("No services enabled in configuration")
  }

  const dryRun = config.options.dryRun
  const skipValidation = config.options.skipValidation
  const targetDir = resolve(config.targetDir)
  const tokens = config.tokens ?? {}

  logger.step(1, 5, `Target directory: ${targetDir}`)
  logger.step(1, 5, `Services: ${enabled.join(", ")}`)

  const secretsByService: Record<string, Record<string, unknown>> = {}
  const packages: string[] = []

  logger.step(2, 5, "Provisioning resources…")
  for (const id of enabled) {
    const adapter = getAdapter(id)
    const serviceConfig = config.services[id]
    if (!serviceConfig) {
      continue
    }
    const token = tokens[id]
    if (!token) {
      throw new Error(`Missing master token for service "${id}"`)
    }

    if (dryRun) {
      logger.info(`[dry-run] Would provision ${adapter.name}`)
      secretsByService[id] = { dryRun: true }
      packages.push(...adapter.packages)
      continue
    }

    const secrets = await adapter.provision(serviceConfig, token)
    secretsByService[id] = secrets as Record<string, unknown>
    packages.push(...adapter.packages)
    logger.success(`Provisioned ${adapter.name}`)
  }

  logger.step(3, 5, "Installing dependencies and injecting code…")
  await installPackages(
    targetDir,
    packages,
    config.options.packageManager,
    dryRun,
  )

  for (const id of enabled) {
    const adapter = getAdapter(id)
    const serviceConfig = config.services[id]
    const secrets = secretsByService[id]
    if (!serviceConfig || !secrets) {
      continue
    }
    if (dryRun) {
      logger.info(`[dry-run] Would inject code for ${adapter.name}`)
      continue
    }
    await adapter.injectCode(targetDir, secrets, serviceConfig)
    logger.success(`Injected ${adapter.name} into codebase`)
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
      if (!serviceConfig || !secrets) {
        continue
      }
      const result = await adapter.validate(secrets, serviceConfig)
      validation.push({
        service: id,
        success: result.success,
        details: result.details,
      })
      if (result.success) {
        logger.success(`${adapter.name}: ${result.details}`)
      } else {
        logger.error(`${adapter.name}: ${result.details}`)
      }
    }

    logger.table(
      validation.map((v) => ({
        Service: v.service,
        Status: v.success ? "PASS" : "FAIL",
        Details: v.details.slice(0, 60),
      })),
    )
  }

  if (config.options.walkthrough && !dryRun) {
    logger.step(5, 5, "Collecting live walkthrough data…")
    const entries = []
    for (const id of enabled) {
      const adapter = getAdapter(id)
      const serviceConfig = config.services[id]
      const secrets = secretsByService[id]
      if (!serviceConfig || !secrets) {
        continue
      }
      try {
        const data = await adapter.getWalkthroughData(secrets, serviceConfig)
        entries.push({ service: adapter.name, data })
      } catch (error) {
        logger.warn(
          `Walkthrough failed for ${adapter.name}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
      }
    }
    renderWalkthrough(entries)
  } else {
    logger.step(5, 5, "Walkthrough skipped")
  }

  return {
    provisioned: enabled,
    validation,
    secretsByService,
  }
}

/**
 * Writes a sanitized bootstrap.config.json (without ephemeral secrets).
 */
export function saveBootstrapConfig(
  path: string,
  config: BootstrapConfig,
  includeTokens: boolean,
): void {
  const payload: BootstrapConfig = {
    ...config,
    tokens: includeTokens ? config.tokens : undefined,
  }
  writeFileSync(path, `${JSON.stringify(payload, null, 2)}\n`, "utf8")
  logger.success(`Saved configuration to ${path}`)
}

/**
 * Writes provisioned secrets to a local .env.bootstrap file.
 */
export function saveBootstrapSecrets(
  path: string,
  secretsByService: Record<string, Record<string, unknown>>,
): void {
  const lines: string[] = ["# Generated by @org/bootstrap-cli", ""]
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

function toEnvKey(key: string): string {
  return key
    .replace(/([a-z])([A-Z])/g, "$1_$2")
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .toUpperCase()
}

export { ADAPTERS }
