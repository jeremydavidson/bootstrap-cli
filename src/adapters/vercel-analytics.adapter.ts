import type {
  ValidationResult,
  VercelAnalyticsServiceConfig,
  WalkthroughData,
} from "../config/schema.js"
import { VercelAnalyticsServiceConfigSchema } from "../config/schema.js"
import { writeBoilerplate } from "../engine/ast.js"
import type { ServiceAdapter } from "./base.js"

export const VercelAnalyticsAdapterConfigSchema = VercelAnalyticsServiceConfigSchema
export type VercelAnalyticsAdapterConfig = VercelAnalyticsServiceConfig

export interface VercelAnalyticsSecrets {
  analytics: boolean
  speedInsights: boolean
}

export class VercelAnalyticsAdapter
implements ServiceAdapter<VercelAnalyticsAdapterConfig, VercelAnalyticsSecrets> {
  readonly id = "vercel-analytics"
  readonly name = "Vercel Analytics"
  readonly category = "analytics" as const
  readonly packages = ["@vercel/analytics", "@vercel/speed-insights"]

  async promptOptions(): Promise<VercelAnalyticsAdapterConfig> {
    const { confirm } = await import("@clack/prompts")
    const analytics = await confirm({
      message: "Enable Vercel Web Analytics?",
      initialValue: true,
    })
    const speedInsights = await confirm({
      message: "Enable Vercel Speed Insights?",
      initialValue: true,
    })
    if (typeof analytics !== "boolean" || typeof speedInsights !== "boolean") {
      throw new Error("Cancelled")
    }
    return { enabled: true, analytics, speedInsights }
  }

  async provision(
    config: VercelAnalyticsAdapterConfig,
    _masterToken: string,
  ): Promise<VercelAnalyticsSecrets> {
    if (!config.analytics && !config.speedInsights) {
      throw new Error("Enable Vercel Analytics or Speed Insights")
    }
    return {
      analytics: config.analytics,
      speedInsights: config.speedInsights,
    }
  }

  async injectCode(targetDir: string, secrets: VercelAnalyticsSecrets): Promise<void> {
    const imports = [
      'import type { ReactElement } from "react"',
      secrets.analytics ? 'import { Analytics } from "@vercel/analytics/react"' : "",
      secrets.speedInsights ? 'import { SpeedInsights } from "@vercel/speed-insights/next"' : "",
    ].filter(Boolean)
    const components = [
      secrets.analytics ? "      <Analytics />" : "",
      secrets.speedInsights ? "      <SpeedInsights />" : "",
    ].filter(Boolean)
    writeBoilerplate(
      targetDir,
      "components/vercel-insights.tsx",
      `${imports.join("\n")}

export function VercelInsights(): ReactElement {
  return (
    <>
${components.join("\n")}
    </>
  )
}
`,
    )
  }

  async validate(secrets: VercelAnalyticsSecrets): Promise<ValidationResult> {
    return {
      success: secrets.analytics || secrets.speedInsights,
      details: secrets.analytics && secrets.speedInsights
        ? "Vercel Analytics and Speed Insights are configured"
        : secrets.analytics
          ? "Vercel Analytics is configured"
          : "Vercel Speed Insights is configured",
    }
  }

  async getWalkthroughData(secrets: VercelAnalyticsSecrets): Promise<WalkthroughData> {
    return {
      resourceName: "vercel-insights",
      dashboardUrl: "https://vercel.com/dashboard",
      liveStatus: { ...secrets },
    }
  }
}

export const vercelAnalyticsAdapter = new VercelAnalyticsAdapter()
