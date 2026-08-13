import { z } from "zod"

import type {
  ValidationResult,
  WalkthroughData,
} from "../config/schema.js"
import { writeBoilerplate } from "../engine/ast.js"
import { upsertEnvVars } from "../engine/env.js"
import { fetchJson } from "../engine/http.js"
import { logger } from "../ui/logger.js"
import type { ServiceAdapter } from "./base.js"

export const BetterStackAdapterConfigSchema = z.object({
  enabled: z.boolean().default(true),
  monitorUrl: z.string().url(),
  monitorName: z.string().min(1),
  checkFrequency: z.number().int().positive().default(180),
})

export type BetterStackAdapterConfig = z.infer<
  typeof BetterStackAdapterConfigSchema
>

export interface BetterStackSecrets {
  monitorId: string
  monitorUrl: string
  monitorName: string
  apiToken: string
}

const BetterStackMonitorSchema = z.object({
  data: z.object({
    id: z.string(),
    type: z.string().optional(),
    attributes: z.object({
      url: z.string().optional(),
      pronounceable_name: z.string().optional(),
      status: z.string().optional(),
    }).optional(),
  }),
})

export class BetterStackAdapter
implements ServiceAdapter<BetterStackAdapterConfig, BetterStackSecrets> {
  readonly id = "betterstack"
  readonly name = "Better Stack Uptime"
  readonly category = "uptime" as const
  readonly packages: string[] = []

  async promptOptions(): Promise<BetterStackAdapterConfig> {
    const { text } = await import("@clack/prompts")
    const monitorUrl = await text({
      message: "URL to monitor",
      placeholder: "https://example.com/health",
      validate: (v) => {
        if (!v) {
          return "Required"
        }
        try {
          new URL(v)
          return undefined
        } catch {
          return "Must be a valid URL"
        }
      },
    })
    if (typeof monitorUrl !== "string") {
      throw new Error("Cancelled")
    }
    const monitorName = await text({
      message: "Monitor name",
      placeholder: "Production health",
      validate: (v) => (v && v.length > 0 ? undefined : "Required"),
    })
    if (typeof monitorName !== "string") {
      throw new Error("Cancelled")
    }
    const frequencyRaw = await text({
      message: "Check frequency (seconds)",
      initialValue: "180",
    })
    const checkFrequency =
      typeof frequencyRaw === "string" && Number.parseInt(frequencyRaw, 10) > 0
        ? Number.parseInt(frequencyRaw, 10)
        : 180

    return {
      enabled: true,
      monitorUrl,
      monitorName,
      checkFrequency,
    }
  }

  async provision(
    config: BetterStackAdapterConfig,
    masterToken: string,
  ): Promise<BetterStackSecrets> {
    logger.info(`Provisioning Better Stack monitor "${config.monitorName}"…`)

    const result = await fetchJson<z.infer<typeof BetterStackMonitorSchema>>(
      "https://uptime.betterstack.com/api/v2/monitors",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${masterToken}`,
        },
        body: {
          url: config.monitorUrl,
          pronounceable_name: config.monitorName,
          monitor_type: "status",
          check_frequency: config.checkFrequency,
          request_timeout: 30,
          recovery_period: 0,
          confirmation_period: 0,
        },
        schema: BetterStackMonitorSchema,
      },
    )

    logger.success(`Better Stack monitor ready: ${result.data.id}`)

    return {
      monitorId: result.data.id,
      monitorUrl: config.monitorUrl,
      monitorName: config.monitorName,
      apiToken: masterToken,
    }
  }

  async injectCode(
    targetDir: string,
    secrets: BetterStackSecrets,
    _config: BetterStackAdapterConfig,
  ): Promise<void> {
    upsertEnvVars(targetDir, {
      BETTERSTACK_MONITOR_ID: secrets.monitorId,
      BETTERSTACK_MONITOR_URL: secrets.monitorUrl,
    })

    writeBoilerplate(
      targetDir,
      "lib/betterstack.ts",
      `/**
 * Better Stack uptime monitor metadata written by bootstrap-cli.
 */
export const betterStackMonitor = {
  id: process.env.BETTERSTACK_MONITOR_ID,
  url: process.env.BETTERSTACK_MONITOR_URL,
} as const
`,
    )
  }

  async validate(
    secrets: BetterStackSecrets,
    _config: BetterStackAdapterConfig,
  ): Promise<ValidationResult> {
    try {
      const monitor = await fetchJson<z.infer<typeof BetterStackMonitorSchema>>(
        `https://uptime.betterstack.com/api/v2/monitors/${secrets.monitorId}`,
        {
          headers: {
            Authorization: `Bearer ${secrets.apiToken}`,
          },
          schema: BetterStackMonitorSchema,
        },
      )

      const status = monitor.data.attributes?.status ?? "unknown"
      const pingDetails = await pingMonitorUrl(secrets.monitorUrl)

      return {
        success: true,
        details: `${pingDetails}; Better Stack monitor ${secrets.monitorId} status: ${status}`,
      }
    } catch (error) {
      return {
        success: false,
        details: error instanceof Error ? error.message : String(error),
      }
    }
  }

  async getWalkthroughData(
    secrets: BetterStackSecrets,
    _config: BetterStackAdapterConfig,
  ): Promise<WalkthroughData> {
    const monitor = await fetchJson<z.infer<typeof BetterStackMonitorSchema>>(
      `https://uptime.betterstack.com/api/v2/monitors/${secrets.monitorId}`,
      {
        headers: {
          Authorization: `Bearer ${secrets.apiToken}`,
        },
        schema: BetterStackMonitorSchema,
      },
    )

    return {
      resourceName: secrets.monitorName,
      dashboardUrl: `https://uptime.betterstack.com/monitors/${secrets.monitorId}`,
      liveStatus: {
        monitorId: secrets.monitorId,
        status: monitor.data.attributes?.status ?? "unknown",
        url: secrets.monitorUrl,
      },
    }
  }
}

export const betterstackAdapter = new BetterStackAdapter()

/**
 * Best-effort ping of the monitored URL. Site TLS/network failures must not
 * fail the Better Stack integration after the monitor was created.
 */
async function pingMonitorUrl(url: string): Promise<string> {
  try {
    const ping = await fetch(url, {
      method: "GET",
      redirect: "follow",
      headers: {
        "User-Agent": "bootstrap-cli-uptime-check",
      },
      signal: AbortSignal.timeout(8000),
    })
    return `Ping ${ping.status}`
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return `Site ping failed (${message})`
  }
}
