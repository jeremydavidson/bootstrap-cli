import { neon } from "@neondatabase/serverless"

import type {
  NeonServiceConfig,
  ValidationResult,
  WalkthroughData,
} from "../config/schema.js"
import { NeonServiceConfigSchema } from "../config/schema.js"
import { writeBoilerplate } from "../engine/ast.js"
import { upsertEnvVars } from "../engine/env.js"
import { logger } from "../ui/logger.js"
import type { ServiceAdapter } from "./base.js"

export const NeonAdapterConfigSchema = NeonServiceConfigSchema
export type NeonAdapterConfig = NeonServiceConfig

export interface NeonSecrets {
  connectionString: string
  databaseName: string
}

export class NeonAdapter
implements ServiceAdapter<NeonAdapterConfig, NeonSecrets> {
  readonly id = "neon"
  readonly name = "Neon Postgres"
  readonly category = "database" as const
  readonly packages = ["@neondatabase/serverless"]

  async promptOptions(): Promise<NeonAdapterConfig> {
    const { text } = await import("@clack/prompts")
    const connectionString = await text({
      message: "Neon Postgres connection string",
      placeholder: "postgresql://user@host/db?sslmode=require",
      validate: (value) => value.startsWith("postgres") ? undefined : "Use a Postgres connection string",
    })
    if (typeof connectionString !== "string") {
      throw new Error("Cancelled")
    }
    return {
      enabled: true,
      connectionString,
      databaseName: "neondb",
    }
  }

  async provision(
    config: NeonAdapterConfig,
    masterToken: string,
  ): Promise<NeonSecrets> {
    const connectionString = config.connectionString?.trim() || masterToken.trim()
    if (!connectionString.startsWith("postgres")) {
      throw new Error("Neon connection string is empty or invalid")
    }
    logger.success(`Neon Postgres connection ready for ${config.databaseName}`)
    return {
      connectionString,
      databaseName: config.databaseName,
    }
  }

  async injectCode(
    targetDir: string,
    secrets: NeonSecrets,
    _config: NeonAdapterConfig,
  ): Promise<void> {
    upsertEnvVars(targetDir, {
      DATABASE_URL: secrets.connectionString,
      NEON_DATABASE_NAME: secrets.databaseName,
    })
    writeBoilerplate(
      targetDir,
      "lib/neon.ts",
      `import { neon } from "@neondatabase/serverless"

export const sql = neon(process.env.DATABASE_URL ?? "")
`,
    )
  }

  async validate(
    secrets: NeonSecrets,
    _config: NeonAdapterConfig,
  ): Promise<ValidationResult> {
    try {
      const sql = neon(secrets.connectionString)
      const result = await sql`SELECT 1 AS connected`
      return {
        success: Array.isArray(result) && result.length > 0,
        details: "Neon Postgres responded to SELECT 1",
      }
    } catch (error) {
      return {
        success: false,
        details: error instanceof Error ? error.message : String(error),
      }
    }
  }

  async getWalkthroughData(
    secrets: NeonSecrets,
    _config: NeonAdapterConfig,
  ): Promise<WalkthroughData> {
    const host = new URL(secrets.connectionString).hostname
    return {
      resourceName: secrets.databaseName,
      dashboardUrl: "https://console.neon.tech",
      liveStatus: {
        databaseName: secrets.databaseName,
        host,
        proof: "SELECT 1",
      },
    }
  }
}

export const neonAdapter = new NeonAdapter()
