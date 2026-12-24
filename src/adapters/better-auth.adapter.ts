import { randomBytes } from "node:crypto"

import type {
  BetterAuthServiceConfig,
  ValidationResult,
  WalkthroughData,
} from "../config/schema.js"
import { BetterAuthServiceConfigSchema } from "../config/schema.js"
import { writeBoilerplate } from "../engine/ast.js"
import { upsertEnvVars } from "../engine/env.js"
import type { ServiceAdapter } from "./base.js"

export const BetterAuthAdapterConfigSchema = BetterAuthServiceConfigSchema
export type BetterAuthAdapterConfig = BetterAuthServiceConfig

export interface BetterAuthSecrets {
  databaseUrl: string
  secret: string
  baseUrl?: string
}

export class BetterAuthAdapter
implements ServiceAdapter<BetterAuthAdapterConfig, BetterAuthSecrets> {
  readonly id = "better-auth"
  readonly name = "Better Auth"
  readonly category = "auth" as const
  readonly packages = ["better-auth", "pg"]

  async promptOptions(): Promise<BetterAuthAdapterConfig> {
    const { text } = await import("@clack/prompts")
    const databaseUrl = await text({
      message: "Better Auth database URL",
      placeholder: "postgresql://user@host/database",
    })
    const baseUrl = await text({
      message: "Application URL (optional)",
      placeholder: "https://example.com",
    })
    if (typeof databaseUrl !== "string" || typeof baseUrl !== "string") {
      throw new Error("Cancelled")
    }
    return {
      enabled: true,
      databaseUrl,
      baseUrl: baseUrl || undefined,
      appName: "Bootstrap App",
    }
  }

  async provision(
    config: BetterAuthAdapterConfig,
    _masterToken: string,
  ): Promise<BetterAuthSecrets> {
    return {
      databaseUrl: config.databaseUrl,
      baseUrl: config.baseUrl,
      secret: randomBytes(32).toString("base64url"),
    }
  }

  async injectCode(
    targetDir: string,
    secrets: BetterAuthSecrets,
    config: BetterAuthAdapterConfig,
  ): Promise<void> {
    upsertEnvVars(targetDir, {
      BETTER_AUTH_DATABASE_URL: secrets.databaseUrl,
      BETTER_AUTH_SECRET: secrets.secret,
      ...(secrets.baseUrl ? { BETTER_AUTH_URL: secrets.baseUrl } : {}),
    })
    writeBoilerplate(
      targetDir,
      "lib/auth.ts",
      `import { betterAuth } from "better-auth"
import { Pool } from "pg"

export const auth = betterAuth({
  appName: ${JSON.stringify(config.appName)},
  database: new Pool({
    connectionString: process.env.BETTER_AUTH_DATABASE_URL ?? process.env.DATABASE_URL,
  }),
  secret: process.env.BETTER_AUTH_SECRET,
  baseURL: process.env.BETTER_AUTH_URL,
})
`,
    )
  }

  async validate(
    secrets: BetterAuthSecrets,
    _config: BetterAuthAdapterConfig,
  ): Promise<ValidationResult> {
    try {
      const url = new URL(secrets.databaseUrl)
      if (!["postgres:", "postgresql:"].includes(url.protocol)) {
        return { success: false, details: "Unsupported Better Auth database URL" }
      }
      return { success: true, details: "Better Auth database URL is configured" }
    } catch (error) {
      return {
        success: false,
        details: error instanceof Error ? error.message : String(error),
      }
    }
  }

  async getWalkthroughData(
    secrets: BetterAuthSecrets,
    _config: BetterAuthAdapterConfig,
  ): Promise<WalkthroughData> {
    return {
      resourceName: "Better Auth",
      dashboardUrl: secrets.baseUrl ?? "https://www.better-auth.com",
      liveStatus: { databaseConfigured: Boolean(secrets.databaseUrl) },
    }
  }
}

export const betterAuthAdapter = new BetterAuthAdapter()
