import type {
  UpstashServiceConfig,
  ValidationResult,
  WalkthroughData,
} from "../config/schema.js"
import { UpstashServiceConfigSchema } from "../config/schema.js"
import { writeBoilerplate } from "../engine/ast.js"
import { upsertEnvVars } from "../engine/env.js"
import type { ServiceAdapter } from "./base.js"

export const UpstashAdapterConfigSchema = UpstashServiceConfigSchema
export type UpstashAdapterConfig = UpstashServiceConfig

export interface UpstashSecrets {
  restUrl: string
  restToken: string
}

export class UpstashAdapter
implements ServiceAdapter<UpstashAdapterConfig, UpstashSecrets> {
  readonly id = "upstash"
  readonly name = "Upstash Redis"
  readonly category = "database" as const
  readonly packages = ["@upstash/redis"]

  async promptOptions(): Promise<UpstashAdapterConfig> {
    const { text } = await import("@clack/prompts")
    const restUrl = await text({ message: "Upstash Redis REST URL" })
    const restToken = await text({ message: "Upstash Redis REST token" })
    if (typeof restUrl !== "string" || typeof restToken !== "string") {
      throw new Error("Cancelled")
    }
    return { enabled: true, restUrl, restToken }
  }

  async provision(
    config: UpstashAdapterConfig,
    masterToken: string,
  ): Promise<UpstashSecrets> {
    const restToken = config.restToken || masterToken.trim()
    if (!restToken) {
      throw new Error("Upstash REST token is empty")
    }
    return { restUrl: config.restUrl.replace(/\/+$/, ""), restToken }
  }

  async injectCode(
    targetDir: string,
    secrets: UpstashSecrets,
    _config: UpstashAdapterConfig,
  ): Promise<void> {
    upsertEnvVars(targetDir, {
      UPSTASH_REDIS_REST_URL: secrets.restUrl,
      UPSTASH_REDIS_REST_TOKEN: secrets.restToken,
    })
    writeBoilerplate(
      targetDir,
      "lib/upstash.ts",
      `import { Redis } from "@upstash/redis"

export const redis = Redis.fromEnv()
`,
    )
  }

  async validate(
    secrets: UpstashSecrets,
    _config: UpstashAdapterConfig,
  ): Promise<ValidationResult> {
    try {
      const response = await fetch(`${secrets.restUrl}/ping`, {
        headers: { Authorization: `Bearer ${secrets.restToken}` },
      })
      const body = await response.text()
      if (!response.ok || body.replaceAll('"', "") !== "PONG") {
        return { success: false, details: `Upstash PING failed: ${body}` }
      }
      return { success: true, details: "Upstash Redis responded to PING" }
    } catch (error) {
      return {
        success: false,
        details: error instanceof Error ? error.message : String(error),
      }
    }
  }

  async getWalkthroughData(
    secrets: UpstashSecrets,
    _config: UpstashAdapterConfig,
  ): Promise<WalkthroughData> {
    return {
      resourceName: new URL(secrets.restUrl).hostname,
      dashboardUrl: "https://console.upstash.com",
      liveStatus: { restUrl: secrets.restUrl, proof: "PING" },
    }
  }
}

export const upstashAdapter = new UpstashAdapter()
