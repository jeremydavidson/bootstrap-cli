import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, relative, sep } from "node:path"

import type { AnyServiceAdapter } from "../adapters/base.js"
import type { ServiceId } from "../config/schema.js"
import { logger } from "../ui/logger.js"
import { readEnvFile, resolveEnvPath, upsertEnvVars } from "./env.js"

/**
 * A provisioned service waiting to be written into a target.
 */
export interface ProvisionedService {
  id: ServiceId
  adapter: AnyServiceAdapter
  config: unknown
  secrets: unknown
}

/**
 * Everything the adapters would have written into an empty project.
 */
export interface StagedOutput {
  env: Record<string, string>
  envByService: Partial<Record<ServiceId, string[]>>
  files: Record<string, string>
  failures: Partial<Record<ServiceId, string>>
}

/**
 * Runs each adapter's injection into its own throwaway directory and collects the result,
 * so Expo and Pulumi targets reuse the exact env names and helpers adapters emit.
 *
 * @param services - Provisioned services, in injection order.
 * @returns Env values, generated files keyed by relative path, and per-service errors.
 */
export async function stageServices(services: ProvisionedService[]): Promise<StagedOutput> {
  const env: Record<string, string> = {}
  const envByService: StagedOutput["envByService"] = {}
  const failures: StagedOutput["failures"] = {}
  const files: Record<string, string> = {}
  for (const service of services) {
    const dir = mkdtempSync(join(tmpdir(), "bootstrap-stage-"))
    try {
      if (Object.keys(env).length > 0) {
        upsertEnvVars(dir, env)
      }
      const before = readEnvFile(resolveEnvPath(dir))
      await logger.quietly(() => service.adapter.injectCode(dir, service.secrets, service.config))
      const after = readEnvFile(resolveEnvPath(dir))
      envByService[service.id] = Object.keys(after).filter((key) => after[key] !== before[key])
      Object.assign(env, after)
      for (const file of listFiles(dir)) {
        const name = relative(dir, file).split(sep).join("/")
        if (!name.startsWith(".env")) {
          files[name] = readFileSync(file, "utf8")
        }
      }
    } catch (error) {
      failures[service.id] = error instanceof Error ? error.message : String(error)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
  return { env, envByService, files, failures }
}

function listFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name)
    return statSync(full).isDirectory() ? listFiles(full) : [full]
  })
}
