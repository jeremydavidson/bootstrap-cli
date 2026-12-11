import { join } from "node:path"

import {
  type SourceFile,
  SyntaxKind,
} from "ts-morph"
import { z } from "zod"

import type {
  BetterStackServiceConfig,
  ValidationResult,
  WalkthroughData,
} from "../config/schema.js"
import { BetterStackServiceConfigSchema } from "../config/schema.js"
import {
  createProject,
  ensureNamedImport,
  findEntrypoint,
  writeBoilerplate,
} from "../engine/ast.js"
import { upsertEnvVars } from "../engine/env.js"
import { fetchJson, HttpError } from "../engine/http.js"
import { findSupportedNextConfig, findUnsupportedNextConfig, resolveNextRouterLayout } from "../engine/next-app.js"
import { logger } from "../ui/logger.js"
import type { ServiceAdapter } from "./base.js"

/**
 * Default Better Stack team name when none is configured.
 */
const DEFAULT_BETTER_STACK_TEAM = "Your team"

/**
 * Sentinel strings treated as an unset optional team slug.
 */
const BLANK_TEAM_VALUES = new Set([
  "",
  "optional",
  "skip",
  "none",
  "n/a",
  "blank",
  "leave blank",
  "leave blank if only one team",
])

/**
 * Treats prompt placeholders / blank answers as unset.
 */
export function normalizeOptionalTeamName(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined
  }
  const trimmed = value.trim()
  if (!trimmed || BLANK_TEAM_VALUES.has(trimmed.toLowerCase())) {
    return undefined
  }
  return trimmed
}

/**
 * Parses `Available teams: "A", "B"` from Better Stack 422 bodies.
 */
export function parseAvailableBetterStackTeams(message: string): string[] {
  const match = /Available teams:\s*(.+)$/i.exec(message.replace(/\s+/g, " ").trim())
  if (!match?.[1]) {
    return []
  }
  return [...match[1].matchAll(/"([^"]+)"/g)]
    .map((entry) => entry[1])
    .filter((name): name is string => Boolean(name))
}

/**
 * Parses `Valid options: 'germany'` from Better Stack 422 bodies.
 */
export function parseAvailableBetterStackRegions(message: string): string[] {
  const match = /Valid options:\s*(.+)$/i.exec(message.replace(/\s+/g, " ").trim())
  if (!match?.[1]) {
    return []
  }
  return [...match[1].matchAll(/'([^']+)'/g)]
    .map((entry) => entry[1])
    .filter((name): name is string => Boolean(name))
}

/**
 * Zod schema for interactive/runtime config used by the Better Stack uptime and logging adapter.
 */
export const BetterStackAdapterConfigSchema = BetterStackServiceConfigSchema

/**
 * Runtime configuration for the Better Stack uptime and logging adapter.
 */
export type BetterStackAdapterConfig = BetterStackServiceConfig

/**
 * Secrets and resource ids produced by Better Stack uptime and logging provisioning.
 */
export interface BetterStackSecrets {
  monitorId: string
  monitorUrl: string
  monitorName: string
  apiToken: string
  sourceId: string
  sourceToken: string
  ingestingHost: string
  applicationId: string
  applicationToken: string
  jsTagToken: string
  errorsIngestingHost: string
}

/**
 * Zod schema for resource attributes.
 */
const ResourceAttributesSchema = z.object({
  url: z.string().optional(),
  pronounceable_name: z.string().optional(),
  status: z.string().optional(),
  name: z.string().optional(),
  token: z.string().optional(),
  ingesting_host: z.string().optional(),
  js_tag_token: z.string().optional(),
  team_name: z.string().nullable().optional(),
  platform: z.string().optional(),
}).passthrough()

/**
 * Zod schema for resource.
 */
const ResourceSchema = z.object({
  id: z.union([z.string(), z.number()]),
  type: z.string().optional(),
  attributes: ResourceAttributesSchema.optional(),
})

/**
 * Zod schema for resource envelope.
 */
const ResourceEnvelopeSchema = z.union([
  ResourceSchema,
  z.object({ data: ResourceSchema }),
])

/**
 * Zod schema for resource list.
 */
const ResourceListSchema = z.object({
  data: z.array(ResourceSchema),
})

/**
 * Better stack resource type used by this module.
 */
type BetterStackResource = z.infer<typeof ResourceSchema>

/**
 * Builds auth headers for vendor API requests.
 */
function authHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
  }
}

/**
 * Unwrap resource.
 */
function unwrapResource(payload: z.infer<typeof ResourceEnvelopeSchema>): BetterStackResource {
  if ("data" in payload) {
    return payload.data
  }
  return payload
}

/**
 * Resource id.
 */
function resourceId(resource: BetterStackResource): string {
  return String(resource.id)
}

/**
 * App name from config.
 */
function appNameFromConfig(config: BetterStackAdapterConfig): string {
  return config.appName ?? config.monitorName
}

/**
 * Team query.
 */
function teamQuery(teamName: string | undefined): string {
  if (!teamName) {
    return ""
  }
  return `?team_name=${encodeURIComponent(teamName)}`
}

/**
 * Adapter implementation for Better Stack uptime and logging.
 */
export class BetterStackAdapter implements ServiceAdapter<BetterStackAdapterConfig, BetterStackSecrets> {
  readonly id = "betterstack"
  readonly name = "Better Stack"
  readonly category = "uptime" as const
  readonly packages = ["@logtail/next"]

  async promptOptions(): Promise<BetterStackAdapterConfig> {
    const { text, select } = await import("@clack/prompts")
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
    const appNameRaw = await text({
      message: "Telemetry source / error-tracking application name",
      initialValue: monitorName,
    })
    const frequencyRaw = await text({
      message: "Check frequency (seconds)",
      initialValue: "180",
    })
    const teamNameRaw = await text({
      message: `Better Stack team name (blank to auto-detect; default "${DEFAULT_BETTER_STACK_TEAM}")`,
      placeholder: DEFAULT_BETTER_STACK_TEAM,
    })
    const dataRegion = await select({
      message: "Telemetry data region (EU is required on Better Stack free tier)",
      options: [
        { value: "germany", label: "Germany (EU) — free-tier default" },
        { value: "us_west", label: "US West" },
        { value: "singapore", label: "Singapore" },
      ],
      initialValue: "germany",
    })
    if (typeof dataRegion !== "string") {
      throw new Error("Cancelled")
    }
    const checkFrequency =
      typeof frequencyRaw === "string" && Number.parseInt(frequencyRaw, 10) > 0
        ? Number.parseInt(frequencyRaw, 10)
        : 180
    const teamName = normalizeOptionalTeamName(teamNameRaw)
    const appName = typeof appNameRaw === "string" && appNameRaw.trim().length > 0
      ? appNameRaw.trim()
      : monitorName

    return {
      enabled: true,
      monitorUrl,
      monitorName,
      checkFrequency,
      appName,
      teamName,
      dataRegion: dataRegion as BetterStackAdapterConfig["dataRegion"],
    }
  }

  async provision(
    config: BetterStackAdapterConfig,
    masterToken: string,
  ): Promise<BetterStackSecrets> {
    const appName = appNameFromConfig(config)
    logger.info(`Provisioning Better Stack uptime, telemetry, and errors for "${appName}"…`)

    const teamName = await this.resolveTeamName(config, masterToken)
    const configWithTeam: BetterStackAdapterConfig = {
      ...config,
      teamName,
    }
    const monitor = await this.upsertMonitor(configWithTeam, masterToken)
    const source = await this.upsertSource(configWithTeam, masterToken, appName, teamName)
    const application = await this.upsertApplication(
      masterToken,
      appName,
      resourceId(source),
      teamName,
    )

    const ingestingHost = source.attributes?.ingesting_host
    const sourceToken = source.attributes?.token
    if (!ingestingHost || !sourceToken) {
      throw new Error("Better Stack source was created but token/ingesting_host was missing")
    }

    const jsTagToken = application.attributes?.js_tag_token ?? ""
    const applicationToken = application.attributes?.token ?? ""
    if (!jsTagToken) {
      logger.warn("Better Stack application has no js_tag_token; RUM snippet will be skipped")
    }

    logger.success(
      `Better Stack ready: monitor ${resourceId(monitor)}, source ${resourceId(source)}, app ${resourceId(application)}`,
    )

    return {
      monitorId: resourceId(monitor),
      monitorUrl: config.monitorUrl,
      monitorName: config.monitorName,
      apiToken: masterToken,
      sourceId: resourceId(source),
      sourceToken,
      ingestingHost,
      applicationId: resourceId(application),
      applicationToken,
      jsTagToken,
      errorsIngestingHost: application.attributes?.ingesting_host ?? "",
    }
  }

  private async resolveTeamName(
    config: BetterStackAdapterConfig,
    masterToken: string,
  ): Promise<string> {
    const requested = normalizeOptionalTeamName(config.teamName)
    if (requested) {
      logger.info(`Using Better Stack team "${requested}"`)
      return requested
    }

    try {
      const listed = await fetchJson<z.infer<typeof ResourceListSchema>>(
        "https://uptime.betterstack.com/api/v2/monitors?per_page=50",
        {
          headers: authHeaders(masterToken),
          schema: ResourceListSchema,
        },
      )
      const fromMonitor = listed.data
        .map((item) => normalizeOptionalTeamName(item.attributes?.team_name))
        .find((name): name is string => Boolean(name))
      if (fromMonitor) {
        logger.info(`Detected Better Stack team "${fromMonitor}" from existing monitors`)
        return fromMonitor
      }
    } catch (error) {
      if (error instanceof HttpError && error.status === 422) {
        const available = parseAvailableBetterStackTeams(`${error.body} ${error.message}`)
        if (available[0]) {
          logger.info(`Detected Better Stack team "${available[0]}" from API error`)
          return available[0]
        }
      }
      logger.debug(
        `Could not auto-detect Better Stack team: ${error instanceof Error ? error.message : String(error)}`,
      )
    }

    logger.info(`Using default Better Stack team "${DEFAULT_BETTER_STACK_TEAM}"`)
    return DEFAULT_BETTER_STACK_TEAM
  }

  private async upsertMonitor(
    config: BetterStackAdapterConfig,
    masterToken: string,
  ): Promise<BetterStackResource> {
    const existing = await this.findMonitor(config, masterToken)
    if (existing) {
      logger.info(`Reusing Better Stack monitor ${resourceId(existing)}`)
      return existing
    }

    const teamName = normalizeOptionalTeamName(config.teamName)
    const body: Record<string, unknown> = {
      url: config.monitorUrl,
      pronounceable_name: config.monitorName,
      monitor_type: "status",
      check_frequency: config.checkFrequency,
      request_timeout: 30,
      recovery_period: 0,
      confirmation_period: 0,
    }
    if (teamName) {
      body.team_name = teamName
    }

    try {
      const result = await fetchJson<z.infer<typeof ResourceEnvelopeSchema>>(
        "https://uptime.betterstack.com/api/v2/monitors",
        {
          method: "POST",
          headers: authHeaders(masterToken),
          body,
          schema: ResourceEnvelopeSchema,
        },
      )
      return unwrapResource(result)
    } catch (error) {
      if (!(error instanceof HttpError) || error.status !== 422) {
        throw error
      }
      const available = parseAvailableBetterStackTeams(`${error.body} ${error.message}`)
      const fallback = available[0] ?? DEFAULT_BETTER_STACK_TEAM
      if (teamName === fallback) {
        throw error
      }
      logger.warn(
        `Better Stack rejected team "${teamName ?? "(none)"}"; retrying with "${fallback}"`,
      )
      const retry = await fetchJson<z.infer<typeof ResourceEnvelopeSchema>>(
        "https://uptime.betterstack.com/api/v2/monitors",
        {
          method: "POST",
          headers: authHeaders(masterToken),
          body: {
            ...body,
            team_name: fallback,
          },
          schema: ResourceEnvelopeSchema,
        },
      )
      return unwrapResource(retry)
    }
  }

  private async findMonitor(
    config: BetterStackAdapterConfig,
    masterToken: string,
  ): Promise<BetterStackResource | undefined> {
    const teamName = normalizeOptionalTeamName(config.teamName)
    const params = new URLSearchParams()
    params.set("url", config.monitorUrl)
    if (teamName) {
      params.set("team_name", teamName)
    }
    try {
      const listed = await fetchJson<z.infer<typeof ResourceListSchema>>(
        `https://uptime.betterstack.com/api/v2/monitors?${params.toString()}`,
        {
          headers: authHeaders(masterToken),
          schema: ResourceListSchema,
        },
      )
      return listed.data.find((item) => {
        const url = item.attributes?.url
        const name = item.attributes?.pronounceable_name
        return url === config.monitorUrl || name === config.monitorName
      })
    } catch (error) {
      logger.debug(
        `Listing Better Stack monitors failed: ${error instanceof Error ? error.message : String(error)}`,
      )
      return undefined
    }
  }

  private async upsertSource(
    config: BetterStackAdapterConfig,
    masterToken: string,
    appName: string,
    teamName: string | undefined,
  ): Promise<BetterStackResource> {
    const existing = await this.findNamedResource(
      `https://telemetry.betterstack.com/api/v1/sources${teamQuery(teamName)}`,
      masterToken,
      appName,
    )
    if (existing) {
      logger.info(`Reusing Better Stack telemetry source ${resourceId(existing)}`)
      if (existing.attributes?.token && existing.attributes.ingesting_host) {
        return existing
      }
      return this.getSource(resourceId(existing), masterToken)
    }

    const body: Record<string, unknown> = {
      name: appName,
      platform: "javascript",
      data_region: config.dataRegion,
    }
    if (teamName) {
      body.team_name = teamName
    }

    try {
      const created = await fetchJson<z.infer<typeof ResourceEnvelopeSchema>>(
        "https://telemetry.betterstack.com/api/v1/sources",
        {
          method: "POST",
          headers: authHeaders(masterToken),
          body,
          schema: ResourceEnvelopeSchema,
        },
      )
      return unwrapResource(created)
    } catch (error) {
      if (needsTeamName(error) && !teamName) {
        throw new Error(
          `${error instanceof Error ? error.message : String(error)} — Global API tokens with multiple teams need a team name.`
          + " Re-run and enter the Better Stack team name (Uptime monitor details show it).",
        )
      }
      const regions = parseAvailableBetterStackRegions(
        error instanceof Error ? `${error instanceof HttpError ? error.body : ""} ${error.message}` : String(error),
      )
      const fallback = regions[0]
      if (fallback && fallback !== body.data_region) {
        logger.warn(
          `Better Stack rejected data region "${String(body.data_region)}"; retrying with "${fallback}"`,
        )
        const retry = await fetchJson<z.infer<typeof ResourceEnvelopeSchema>>(
          "https://telemetry.betterstack.com/api/v1/sources",
          {
            method: "POST",
            headers: authHeaders(masterToken),
            body: {
              ...body,
              data_region: fallback,
            },
            schema: ResourceEnvelopeSchema,
          },
        )
        return unwrapResource(retry)
      }
      throw error
    }
  }

  private async getSource(
    sourceId: string,
    masterToken: string,
  ): Promise<BetterStackResource> {
    const payload = await fetchJson<z.infer<typeof ResourceEnvelopeSchema>>(
      `https://telemetry.betterstack.com/api/v1/sources/${sourceId}`,
      {
        headers: authHeaders(masterToken),
        schema: ResourceEnvelopeSchema,
      },
    )
    return unwrapResource(payload)
  }

  private async upsertApplication(
    masterToken: string,
    appName: string,
    sourceId: string,
    teamName: string | undefined,
  ): Promise<BetterStackResource> {
    const existing = await this.findNamedResource(
      `https://errors.betterstack.com/api/v1/applications${teamQuery(teamName)}`,
      masterToken,
      appName,
    )
    if (existing) {
      logger.info(`Reusing Better Stack errors application ${resourceId(existing)}`)
      if (existing.attributes?.js_tag_token) {
        return existing
      }
      return this.getApplication(resourceId(existing), masterToken)
    }

    const body: Record<string, unknown> = {
      name: appName,
      platform: "next_js_errors",
      correlate_with_source_id: sourceId,
    }
    if (teamName) {
      body.team_name = teamName
    }

    try {
      const created = await fetchJson<z.infer<typeof ResourceEnvelopeSchema>>(
        "https://errors.betterstack.com/api/v1/applications",
        {
          method: "POST",
          headers: authHeaders(masterToken),
          body,
          schema: ResourceEnvelopeSchema,
        },
      )
      return unwrapResource(created)
    } catch (error) {
      if (needsTeamName(error) && !teamName) {
        throw new Error(
          `${error instanceof Error ? error.message : String(error)} — Global API tokens with multiple teams need a team name.`
          + " Re-run and enter the Better Stack team name.",
        )
      }
      throw error
    }
  }

  private async getApplication(
    applicationId: string,
    masterToken: string,
  ): Promise<BetterStackResource> {
    const payload = await fetchJson<z.infer<typeof ResourceEnvelopeSchema>>(
      `https://errors.betterstack.com/api/v1/applications/${applicationId}`,
      {
        headers: authHeaders(masterToken),
        schema: ResourceEnvelopeSchema,
      },
    )
    return unwrapResource(payload)
  }

  private async findNamedResource(
    url: string,
    masterToken: string,
    name: string,
  ): Promise<BetterStackResource | undefined> {
    try {
      const listed = await fetchJson<z.infer<typeof ResourceListSchema>>(
        url,
        {
          headers: authHeaders(masterToken),
          schema: ResourceListSchema,
        },
      )
      return listed.data.find((item) => item.attributes?.name === name)
    } catch (error) {
      logger.debug(
        `Listing Better Stack resources at ${url} failed: ${error instanceof Error ? error.message : String(error)}`,
      )
      return undefined
    }
  }

  async injectCode(
    targetDir: string,
    secrets: BetterStackSecrets,
    _config: BetterStackAdapterConfig,
  ): Promise<void> {
    const ingestingUrl = secrets.ingestingHost
      ? `https://${secrets.ingestingHost.replace(/^https?:\/\//, "")}`
      : ""

    upsertEnvVars(targetDir, {
      BETTERSTACK_MONITOR_ID: secrets.monitorId,
      BETTERSTACK_MONITOR_URL: secrets.monitorUrl,
      BETTERSTACK_SOURCE_ID: secrets.sourceId ?? "",
      BETTERSTACK_APPLICATION_ID: secrets.applicationId ?? "",
      NEXT_PUBLIC_BETTER_STACK_SOURCE_TOKEN: secrets.sourceToken ?? "",
      NEXT_PUBLIC_BETTER_STACK_INGESTING_URL: ingestingUrl,
      NEXT_PUBLIC_BETTER_STACK_PROXY_PATH: "/betterstack",
      NEXT_PUBLIC_BETTER_STACK_JS_TAG_TOKEN: secrets.jsTagToken ?? "",
    })

    writeBoilerplate(
      targetDir,
      "lib/betterstack.ts",
      `/**
 * Better Stack uptime, telemetry, and error-tracking metadata written by bootstrap-cli.
 */
export const betterStackMonitor = {
  id: process.env.BETTERSTACK_MONITOR_ID,
  url: process.env.BETTERSTACK_MONITOR_URL,
} as const

export const betterStackTelemetry = {
  sourceId: process.env.BETTERSTACK_SOURCE_ID,
  ingestingUrl: process.env.NEXT_PUBLIC_BETTER_STACK_INGESTING_URL,
} as const

export const betterStackErrors = {
  applicationId: process.env.BETTERSTACK_APPLICATION_ID,
} as const
`,
    )

    if (!secrets.sourceToken) {
      return
    }

    writeBoilerplate(
      targetDir,
      "components/betterstack-rum.tsx",
      betterStackRumSource(),
    )

    const entry = findEntrypoint(targetDir)
    const routesRoot = resolveAppDir(targetDir)
    writeBoilerplate(
      targetDir,
      join(relativeToTarget(targetDir, routesRoot), "betterstack/logs/route.ts"),
      "export { POST } from \"@logtail/next/proxy\"\n",
    )
    writeBoilerplate(
      targetDir,
      join(relativeToTarget(targetDir, routesRoot), "betterstack/web-vitals/route.ts"),
      "export { POST } from \"@logtail/next/proxy\"\n",
    )
    writeBoilerplate(
      targetDir,
      join(relativeToTarget(targetDir, routesRoot), "error.tsx"),
      betterStackErrorPageSource(),
    )

    await wrapNextConfigWithBetterStack(targetDir)
    await injectLayoutComponents(targetDir, entry)
  }

  async validate(
    secrets: BetterStackSecrets,
    _config: BetterStackAdapterConfig,
  ): Promise<ValidationResult> {
    try {
      const monitor = await fetchJson<z.infer<typeof ResourceEnvelopeSchema>>(
        `https://uptime.betterstack.com/api/v2/monitors/${secrets.monitorId}`,
        {
          headers: authHeaders(secrets.apiToken),
          schema: ResourceEnvelopeSchema,
        },
      )
      const status = unwrapResource(monitor).attributes?.status ?? "unknown"
      const pingDetails = await pingMonitorUrl(secrets.monitorUrl)
      const ingestDetails = await pingTelemetryIngest(secrets)

      return {
        success: true,
        details: `${pingDetails}; monitor ${secrets.monitorId} status: ${status}; ${ingestDetails}`,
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
    const monitor = await fetchJson<z.infer<typeof ResourceEnvelopeSchema>>(
      `https://uptime.betterstack.com/api/v2/monitors/${secrets.monitorId}`,
      {
        headers: authHeaders(secrets.apiToken),
        schema: ResourceEnvelopeSchema,
      },
    )

    return {
      resourceName: secrets.monitorName,
      dashboardUrl: `https://uptime.betterstack.com/monitors/${secrets.monitorId}`,
      liveStatus: {
        monitorId: secrets.monitorId,
        status: unwrapResource(monitor).attributes?.status ?? "unknown",
        url: secrets.monitorUrl,
        sourceId: secrets.sourceId,
        applicationId: secrets.applicationId,
        rum: secrets.jsTagToken ? "js-tag injected" : "missing js_tag_token",
        telemetryDashboard: "https://betterstack.com/logs",
        errorsDashboard: "https://betterstack.com/errors",
      },
    }
  }
}

/**
 * Registered ServiceAdapter for Better Stack uptime and logging.
 */
export const betterstackAdapter = new BetterStackAdapter()

/**
 * Needs team name.
 */
function needsTeamName(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /team(_name)?/i.test(message)
}

/**
 * Resolves app dir.
 */
function resolveAppDir(targetDir: string): string {
  const appDir = resolveNextRouterLayout(targetDir).appDir
  return join(targetDir, appDir ?? "app")
}

/**
 * Relative to target.
 */
function relativeToTarget(targetDir: string, absolute: string): string {
  return absolute.startsWith(targetDir)
    ? absolute.slice(targetDir.length).replace(/^[/\\]/, "")
    : absolute
}

/**
 * Better stack rum source.
 */
function betterStackRumSource(): string {
  return `/**
 * Better Stack JS tag for Error Tracking and Real User Monitoring.
 * Do not load this alongside a standalone Sentry browser SDK on the same page
 * if Better Stack session replay collides with @sentry/nextjs — prefer one RUM SDK.
 */
import Script from "next/script"

export function BetterStackRum() {
  const token = process.env.NEXT_PUBLIC_BETTER_STACK_JS_TAG_TOKEN
  if (!token) {
    return null
  }

  const environment = process.env.NODE_ENV ?? "development"

  return (
    <Script id="betterstack-js-tag" strategy="afterInteractive">
      {\`!function(b,e,t,r){b[t]=b[t]||function(){(b[t].q=b[t].q||[]).push(arguments)};b[t].l=+new Date;var s=e.createElement("script");s.async=1;s.crossOrigin="anonymous";s.src="https://betterstack.net/b.js?t="+r;(e.head||e.getElementsByTagName("head")[0]).appendChild(s)}(window,document,"betterstack",\${JSON.stringify(token)});betterstack("init",{environment:\${JSON.stringify(environment)}});\`}
    </Script>
  )
}
`
}

/**
 * Better stack error page source.
 */
function betterStackErrorPageSource(): string {
  return `"use client"

import { LogLevel } from "@logtail/next"
import { useLogger } from "@logtail/next/hooks"
import { usePathname } from "next/navigation"

export default function ErrorPage({
  error,
}: {
  error: Error & { digest?: string }
}) {
  const pathname = usePathname()
  const log = useLogger({ source: "error.tsx" })
  log.logHttpRequest(
    LogLevel.error,
    error.message,
    {
      host: typeof window === "undefined" ? "" : window.location.href,
      path: pathname,
      statusCode: 500,
    },
    {
      error: error.name,
      stack: error.stack,
      digest: error.digest,
    },
  )

  return (
    <div>
      <h1>Something went wrong</h1>
      <p>{error.message}</p>
    </div>
  )
}
`
}

/**
 * Wraps next config with better stack.
 */
async function wrapNextConfigWithBetterStack(targetDir: string): Promise<void> {
  const relative = findSupportedNextConfig(targetDir)
  if (!relative) {
    const rejected = findUnsupportedNextConfig(targetDir)
    if (rejected) {
      logger.warn(
        `${rejected} is not loaded by Next.js. Supported names are next.config.js, next.config.mjs, next.config.ts, and next.config.mts.`,
      )
      return
    }
    writeBoilerplate(
      targetDir,
      "next.config.ts",
      `import { withBetterStack } from "@logtail/next"

const nextConfig = {}

export default withBetterStack(nextConfig)
`,
    )
    return
  }

  const project = createProject(targetDir)
  const sourceFile = project.addSourceFileAtPathIfExists(join(targetDir, relative))
    ?? project.addSourceFileAtPath(join(targetDir, relative))
  if (sourceFile.getFullText().includes("withBetterStack(")) {
    ensureBetterStackImport(sourceFile, relative)
    await sourceFile.save()
    return
  }

  const wrappedEsm = wrapEsmDefaultExport(sourceFile)
  const wrappedCjs = wrappedEsm ? false : wrapCommonJsModuleExports(sourceFile)
  if (!wrappedEsm && !wrappedCjs) {
    logger.warn(`Could not wrap ${relative} with withBetterStack; no export default or module.exports found`)
    ensureBetterStackImport(sourceFile, relative)
    await sourceFile.save()
    return
  }

  ensureBetterStackImport(sourceFile, relative)
  await sourceFile.save()
  logger.success(`Wrapped ${relative} with withBetterStack`)
}

/**
 * Adds the Better Stack helper import using ESM or CJS based on the config style.
 */
export function ensureBetterStackImport(
  sourceFile: SourceFile,
  relativePath: string,
): void {
  const text = sourceFile.getFullText()
  const prefersCjs = /\bmodule\.exports\b|\brequire\s*\(/.test(text)
    && !/\bexport\s+default\b/.test(text)
  const isMjsOrTs = relativePath.endsWith(".mjs")
    || relativePath.endsWith(".ts")
    || relativePath.endsWith(".mts")

  if (prefersCjs && !isMjsOrTs) {
    const existingImport = sourceFile.getImportDeclaration("@logtail/next")
    if (existingImport) {
      existingImport.remove()
    }
    if (!/require\(["']@logtail\/next["']\)/.test(sourceFile.getFullText())) {
      sourceFile.insertStatements(
        0,
        "const { withBetterStack } = require(\"@logtail/next\")",
      )
    }
    return
  }

  const requireDecl = sourceFile.getVariableStatements().find((statement) => {
    return /require\(["']@logtail\/next["']\)/.test(statement.getText())
  })
  if (requireDecl && /\bexport\s+default\b/.test(sourceFile.getFullText())) {
    requireDecl.remove()
  }
  ensureNamedImport(sourceFile, "@logtail/next", ["withBetterStack"])
}

/**
 * Wraps `export default …` / `export = …` assignments.
 */
export function wrapEsmDefaultExport(sourceFile: SourceFile): boolean {
  const assignments = sourceFile.getExportAssignments()
  if (assignments.length === 0) {
    return false
  }
  let wrapped = false
  for (const assignment of assignments) {
    const expression = assignment.getExpression()
    if (!expression) {
      continue
    }
    if (expression.getText().startsWith("withBetterStack(")) {
      wrapped = true
      continue
    }
    assignment.setExpression(`withBetterStack(${expression.getText()})`)
    wrapped = true
  }
  return wrapped
}

/**
 * Wraps CommonJS `module.exports = …` (and `exports.default = …`) configs.
 */
export function wrapCommonJsModuleExports(sourceFile: SourceFile): boolean {
  let wrapped = false
  for (const statement of sourceFile.getStatements()) {
    if (!statement.isKind(SyntaxKind.ExpressionStatement)) {
      continue
    }
    const expression = statement.getExpression()
    if (!expression.isKind(SyntaxKind.BinaryExpression)) {
      continue
    }
    if (expression.getOperatorToken().getKind() !== SyntaxKind.EqualsToken) {
      continue
    }
    const left = expression.getLeft().getText().replace(/\s+/g, "")
    if (left !== "module.exports" && left !== "exports.default") {
      continue
    }
    const right = expression.getRight()
    if (right.getText().startsWith("withBetterStack(")) {
      wrapped = true
      continue
    }
    right.replaceWithText(`withBetterStack(${right.getText()})`)
    wrapped = true
  }
  return wrapped
}

/**
 * Injects layout components into the target app.
 */
async function injectLayoutComponents(
  targetDir: string,
  entry: string | undefined,
): Promise<void> {
  if (!entry || (!entry.includes("layout") && !entry.includes("_app"))) {
    return
  }
  const project = createProject(targetDir)
  const sourceFile = project.addSourceFileAtPathIfExists(entry)
    ?? project.addSourceFileAtPath(entry)
  ensureNamedImport(sourceFile, "@/components/betterstack-rum", ["BetterStackRum"])
  ensureNamedImport(sourceFile, "@logtail/next/webVitals", ["BetterStackWebVitals"])
  const text = sourceFile.getFullText()
  if (!text.includes("<BetterStackRum")) {
    sourceFile.replaceWithText(
      text.replace(
        "{children}",
        "<BetterStackRum />\n        <BetterStackWebVitals />\n        {children}",
      ),
    )
  }
  await sourceFile.save()
}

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

/**
 * Ping telemetry ingest.
 */
async function pingTelemetryIngest(secrets: BetterStackSecrets): Promise<string> {
  if (!secrets.sourceToken || !secrets.ingestingHost) {
    return "telemetry ingest skipped (no source token)"
  }
  const host = secrets.ingestingHost.replace(/^https?:\/\//, "")
  try {
    const response = await fetch(`https://${host}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${secrets.sourceToken}`,
      },
      body: JSON.stringify({
        dt: new Date().toISOString(),
        message: "bootstrap-cli $bootstrap_test",
        level: "info",
      }),
      signal: AbortSignal.timeout(8000),
    })
    if (!response.ok) {
      const body = await response.text()
      return `telemetry ingest ${response.status}: ${body.slice(0, 80)}`
    }
    return "telemetry ingest accepted"
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return `telemetry ingest failed (${message})`
  }
}
