import { existsSync, readFileSync } from "node:fs"
import { dirname, join, relative } from "node:path"

import { Project, SyntaxKind } from "ts-morph"

import type { ServiceId } from "../config/schema.js"
import { logger } from "../ui/logger.js"
import { writeBoilerplate } from "./ast.js"
import { resolveNextRouterLayout } from "./next-app.js"

/**
 * Default display order for platforms in startup connectivity checks.
 */
export const STARTUP_PLATFORM_ORDER: ServiceId[] = [
  "sentry",
  "posthog",
  "resend",
  "brevo",
  "ses",
  "twilio",
  "telnyx",
  "betterstack",
  "turso",
  "grafana",
  "newrelic",
  "datadog",
  "clerk",
  "stripe",
  "neon",
  "supabase",
  "s3",
  "upstash",
]

/**
 * Resolved paths for injecting Next.js instrumentation and startup modules.
 */
export interface StartupPathLayout {
  libDir: string
  instrumentationFile: string
  checksModule: string
  otelModule: string
  sentryServerModule: string
  sentryEdgeModule: string
}

/**
 * Masks a secret for startup logs while leaving enough prefix/suffix to identify it.
 */
export function obfuscateSecret(value: string): string {
  const trimmed = value.trim()
  if (trimmed.length === 0) {
    return "(empty)"
  }
  if (trimmed.length <= 8) {
    return "••••"
  }
  return `${trimmed.slice(0, 4)}…${trimmed.slice(-4)}`
}

/**
 * Unions previously injected platforms with this run, preserving a stable order.
 */
export function mergeStartupPlatforms(
  existing: string[],
  incoming: string[],
): ServiceId[] {
  const allowed = new Set<string>(STARTUP_PLATFORM_ORDER)
  const selected = new Set<ServiceId>()
  for (const id of [...existing, ...incoming]) {
    if (allowed.has(id)) {
      selected.add(id as ServiceId)
    }
  }
  return STARTUP_PLATFORM_ORDER.filter((id) => selected.has(id))
}

/**
 * Reads service ids from an existing lib/startup-platforms.ts file.
 */
export function parseStartupPlatformsSource(source: string): ServiceId[] {
  const quoted = [...source.matchAll(/"([a-z0-9-]+)"/g)].map((match) => match[1] ?? "")
  return mergeStartupPlatforms(quoted, [])
}

/**
 * Emits the platforms registry imported by the app startup checker.
 */
export function buildStartupPlatformsSource(platforms: ServiceId[]): string {
  const list = platforms.map((id) => `"${id}"`).join(", ")
  return `/**
 * Platforms selected by bootstrap-cli for Next.js startup connectivity checks.
 */
export const startupPlatforms = [${list}] as const

export type StartupPlatform = (typeof startupPlatforms)[number]
`
}

/**
 * To module specifier.
 */
function toModuleSpecifier(fromFile: string, toFile: string): string {
  const rel = relative(dirname(fromFile), toFile).replaceAll("\\", "/")
  const withoutExt = rel.replace(/\.tsx?$/, "")
  if (withoutExt.startsWith(".")) {
    return withoutExt
  }
  return `./${withoutExt}`
}

/**
 * Resolves lib/ and instrumentation for app/ or src/app layouts.
 * When a src/ directory exists, Next.js loads src/instrumentation and ignores a root copy.
 */
export function resolveStartupPathLayout(targetDir: string): StartupPathLayout {
  const layout = resolveNextRouterLayout(targetDir)
  return {
    libDir: layout.libDir,
    instrumentationFile: layout.instrumentationFile,
    checksModule: toModuleSpecifier(
      layout.instrumentationFile,
      join(layout.libDir, "startup-checks.ts"),
    ),
    otelModule: toModuleSpecifier(
      layout.instrumentationFile,
      join(layout.libDir, "otel.ts"),
    ),
    sentryServerModule: toModuleSpecifier(layout.instrumentationFile, "sentry.server.config.ts"),
    sentryEdgeModule: toModuleSpecifier(layout.instrumentationFile, "sentry.edge.config.ts"),
  }
}

/**
 * Next.js register() hook that runs startup checks on the Node.js runtime.
 */
export function buildInstrumentationSource(
  layout: StartupPathLayout,
  sentry: boolean,
  otel = false,
): string {
  const sentryImport = sentry
    ? `import * as Sentry from "@sentry/nextjs"

`
    : ""
  const otelRegister = otel
    ? `    const { registerOTelFromEnv } = await import("${layout.otelModule}")
    registerOTelFromEnv()
`
    : ""
  const nodeBlock = sentry || otel
    ? `  if (process.env.NEXT_RUNTIME === "nodejs") {
${sentry ? `    await import("${layout.sentryServerModule}")
` : ""}${otelRegister}  }

`
    : ""
  const runtimeBlock = sentry
    ? `  if (process.env.NEXT_RUNTIME === "edge") {
    await import("${layout.sentryEdgeModule}")
    return
  }

${nodeBlock}`
    : `  if (process.env.NEXT_RUNTIME === "edge") {
    return
  }

${nodeBlock}`
  const sentryExport = sentry
    ? `
export const onRequestError = Sentry.captureRequestError
`
    : ""

  return `${sentryImport}/**
 * Next.js instrumentation hook written by bootstrap-cli.
 * Runs platform connectivity checks once on Node.js server startup.
 */
export async function register(): Promise<void> {
${runtimeBlock}  const { runStartupChecks } = await import("${layout.checksModule}")
  await runStartupChecks()
}
${sentryExport}`
}

/**
 * App-side startup checker: env status (secrets obfuscated) plus HTTP connectivity.
 */
export function buildStartupChecksSource(): string {
  return `import { startupPlatforms } from "./startup-platforms"

const ANSI = {
  reset: "\\x1b[0m",
  bold: "\\x1b[1m",
  dim: "\\x1b[2m",
  red: "\\x1b[31m",
  green: "\\x1b[32m",
  yellow: "\\x1b[33m",
  magenta: "\\x1b[35m",
  cyan: "\\x1b[36m",
} as const

const CHECK_TIMEOUT_MS = 8000

interface PlatformCheck {
  title: string
  icon: string
  envKeys: string[]
  requiredAny: string[]
  requiredAll: string[]
  probe: () => Promise<string>
}

function paint(color: string, text: string): string {
  return \`\${color}\${text}\${ANSI.reset}\`
}

function obfuscateSecret(value: string): string {
  const trimmed = value.trim()
  if (trimmed.length === 0) {
    return "(empty)"
  }
  if (trimmed.length <= 8) {
    return "••••"
  }
  return \`\${trimmed.slice(0, 4)}…\${trimmed.slice(-4)}\`
}

function logLine(icon: string, color: string, label: string, detail: string): void {
  const padded = label.padEnd(28)
  console.log(\`  \${color}\${icon}\${ANSI.reset}  \${paint(ANSI.bold, padded)} \${paint(ANSI.dim, detail)}\`)
}

function readEnv(name: string): string | undefined {
  const value = process.env[name]
  if (typeof value !== "string") {
    return undefined
  }
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function firstEnv(names: string[]): string | undefined {
  for (const name of names) {
    const value = readEnv(name)
    if (value) {
      return value
    }
  }
  return undefined
}

async function ping(
  url: string,
  init: RequestInit,
  accept: (status: number) => boolean,
): Promise<string> {
  const response = await fetch(url, {
    ...init,
    redirect: "follow",
    signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
  })
  if (!accept(response.status)) {
    throw new Error(\`HTTP \${response.status}\`)
  }
  return \`HTTP \${response.status}\`
}

function sentryEnvelopeUrl(dsn: string): string {
  const parsed = new URL(dsn)
  const projectId = parsed.pathname.replace(/^\\//, "").replace(/\\/$/, "")
  if (!parsed.username || !projectId) {
    throw new Error("Sentry DSN is missing a public key or project id")
  }
  return \`\${parsed.protocol}//\${parsed.host}/api/\${projectId}/envelope/\`
}

function tursoHttpUrl(databaseUrl: string): string {
  if (databaseUrl.startsWith("libsql://")) {
    return \`https://\${databaseUrl.slice("libsql://".length)}\`
  }
  return databaseUrl.replace(/\\/$/, "")
}

function parseOtlpHeaders(raw: string): Record<string, string> {
  const headers: Record<string, string> = {}
  for (const part of raw.split(",")) {
    const index = part.indexOf("=")
    if (index <= 0) {
      continue
    }
    const key = part.slice(0, index).trim()
    const value = decodeURIComponent(part.slice(index + 1).trim())
    if (key.length > 0) {
      headers[key] = value
    }
  }
  return headers
}

function otlpSignalUrl(endpoint: string, signal: "traces" | "logs" | "metrics"): string {
  const trimmed = endpoint.replace(/\\/$/, "")
  const suffix = "/v1/" + signal
  if (trimmed.endsWith(suffix)) {
    return trimmed
  }
  return \`\${trimmed}\${suffix}\`
}

function unixNanoNow(offsetMs = 0): string {
  return String(BigInt(Date.now() + offsetMs) * BigInt(1000000))
}

function randomHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")
}

function otlpResource(serviceName: string) {
  return {
    attributes: [
      { key: "service.name", value: { stringValue: serviceName } },
      { key: "telemetry.sdk.language", value: { stringValue: "nodejs" } },
    ],
  }
}

function otlpJsonTrace(name: string, serviceName: string): string {
  const startNs = unixNanoNow()
  const endNs = unixNanoNow(12)
  return JSON.stringify({
    resourceSpans: [{
      resource: otlpResource(serviceName),
      scopeSpans: [{
        scope: { name: "bootstrap-cli-startup" },
        spans: [{
          traceId: randomHex(16),
          spanId: randomHex(8),
          name,
          kind: 2,
          startTimeUnixNano: startNs,
          endTimeUnixNano: endNs,
          attributes: [
            { key: "proof", value: { stringValue: "startup-check" } },
            { key: "http.request.method", value: { stringValue: "GET" } },
            { key: "http.route", value: { stringValue: "/" } },
            { key: "http.response.status_code", value: { intValue: 200 } },
          ],
        }],
      }],
    }],
  })
}

function otlpJsonLog(body: string, serviceName: string): string {
  const timeNs = unixNanoNow()
  return JSON.stringify({
    resourceLogs: [{
      resource: otlpResource(serviceName),
      scopeLogs: [{
        scope: { name: "bootstrap-cli-startup" },
        logRecords: [{
          timeUnixNano: timeNs,
          observedTimeUnixNano: timeNs,
          severityNumber: 9,
          severityText: "INFO",
          body: { stringValue: body },
          attributes: [
            { key: "proof", value: { stringValue: "startup-check" } },
          ],
        }],
      }],
    }],
  })
}

function otlpJsonMetric(serviceName: string): string {
  const startNs = unixNanoNow(-12)
  const timeNs = unixNanoNow()
  return JSON.stringify({
    resourceMetrics: [{
      resource: otlpResource(serviceName),
      scopeMetrics: [{
        scope: { name: "bootstrap-cli-startup" },
        metrics: [{
          name: "http.server.request.duration",
          unit: "s",
          histogram: {
            aggregationTemporality: 2,
            dataPoints: [{
              attributes: [
                { key: "proof", value: { stringValue: "startup-check" } },
                { key: "http.request.method", value: { stringValue: "GET" } },
                { key: "http.route", value: { stringValue: "/" } },
                { key: "http.response.status_code", value: { intValue: 200 } },
              ],
              startTimeUnixNano: startNs,
              timeUnixNano: timeNs,
              count: "1",
              sum: 0.012,
              bucketCounts: ["0", "1", "0", "0", "0"],
              explicitBounds: [0.005, 0.01, 0.025, 0.05],
            }],
          },
        }],
      }],
    }],
  })
}

async function pingOtlp(endpoint: string, headersRaw: string, spanName: string): Promise<string> {
  const serviceName = readEnv("OTEL_SERVICE_NAME") ?? "next-app"
  const headers = {
    "Content-Type": "application/json",
    ...parseOtlpHeaders(headersRaw),
  }
  const traces = await ping(
    otlpSignalUrl(endpoint, "traces"),
    { method: "POST", headers, body: otlpJsonTrace(spanName, serviceName) },
    (status) => status >= 200 && status < 300,
  )
  const logs = await ping(
    otlpSignalUrl(endpoint, "logs"),
    { method: "POST", headers, body: otlpJsonLog(spanName, serviceName) },
    (status) => status >= 200 && status < 300,
  )
  const metrics = await ping(
    otlpSignalUrl(endpoint, "metrics"),
    { method: "POST", headers, body: otlpJsonMetric(serviceName) },
    (status) => status >= 200 && status < 300,
  )
  return \`traces \${traces}, logs \${logs}, metrics \${metrics}\`
}

const platformChecks: Record<string, PlatformCheck> = {
  sentry: {
    title: "Sentry",
    icon: "🐛",
    envKeys: ["SENTRY_DSN", "NEXT_PUBLIC_SENTRY_DSN"],
    requiredAny: ["SENTRY_DSN", "NEXT_PUBLIC_SENTRY_DSN"],
    requiredAll: [],
    probe: async () => {
      const dsn = firstEnv(["SENTRY_DSN", "NEXT_PUBLIC_SENTRY_DSN"])
      if (!dsn) {
        throw new Error("Sentry DSN is not set")
      }
      return ping(
        sentryEnvelopeUrl(dsn),
        {
          method: "POST",
          headers: { "Content-Type": "application/x-sentry-envelope" },
          body: "",
        },
        (status) => status >= 200 && status < 500,
      )
    },
  },
  posthog: {
    title: "PostHog",
    icon: "🦔",
    envKeys: ["POSTHOG_API_KEY", "NEXT_PUBLIC_POSTHOG_KEY", "POSTHOG_HOST", "NEXT_PUBLIC_POSTHOG_HOST"],
    requiredAny: ["POSTHOG_API_KEY", "NEXT_PUBLIC_POSTHOG_KEY"],
    requiredAll: [],
    probe: async () => {
      const key = firstEnv(["POSTHOG_API_KEY", "NEXT_PUBLIC_POSTHOG_KEY"])
      const host = (firstEnv(["POSTHOG_HOST", "NEXT_PUBLIC_POSTHOG_HOST"])
        ?? "https://us.i.posthog.com").replace(/\\/$/, "")
      if (!key) {
        throw new Error("PostHog API key is not set")
      }
      return ping(
        \`\${host}/decide/?v=3\`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            token: key,
            distinct_id: "startup-check",
          }),
        },
        (status) => status >= 200 && status < 300,
      )
    },
  },
  resend: {
    title: "Resend",
    icon: "📧",
    envKeys: ["RESEND_API_KEY", "RESEND_DOMAIN"],
    requiredAny: ["RESEND_API_KEY"],
    requiredAll: [],
    probe: async () => {
      const apiKey = readEnv("RESEND_API_KEY")
      if (!apiKey) {
        throw new Error("RESEND_API_KEY is not set")
      }
      return ping(
        "https://api.resend.com/domains",
        {
          headers: { Authorization: \`Bearer \${apiKey}\` },
        },
        (status) => status >= 200 && status < 300,
      )
    },
  },
  brevo: {
    title: "Brevo",
    icon: "✉️",
    envKeys: ["BREVO_API_KEY", "BREVO_DOMAIN", "BREVO_FROM_EMAIL"],
    requiredAny: ["BREVO_API_KEY"],
    requiredAll: [],
    probe: async () => {
      const apiKey = readEnv("BREVO_API_KEY")
      if (!apiKey) {
        throw new Error("BREVO_API_KEY is not set")
      }
      return ping(
        "https://api.brevo.com/v3/account",
        {
          headers: { "api-key": apiKey },
        },
        (status) => status >= 200 && status < 300,
      )
    },
  },
  ses: {
    title: "Amazon SES",
    icon: "📬",
    envKeys: [
      "AWS_REGION",
      "SES_REGION",
      "SES_FROM_EMAIL",
      "SES_DOMAIN",
      "SES_APP_AUTH_MODE",
      "AWS_ACCESS_KEY_ID",
      "AWS_SECRET_ACCESS_KEY",
      "AWS_SESSION_TOKEN",
      "AWS_PROFILE",
    ],
    requiredAny: ["SES_FROM_EMAIL"],
    requiredAll: [],
    probe: async () => {
      const fromEmail = readEnv("SES_FROM_EMAIL")
      const region = readEnv("SES_REGION") || readEnv("AWS_REGION")
      if (!fromEmail) {
        throw new Error("SES_FROM_EMAIL is not set")
      }
      if (!region) {
        throw new Error("AWS_REGION or SES_REGION is not set")
      }
      const authMode = readEnv("SES_APP_AUTH_MODE") || "accessKey"
      if (authMode === "accessKey") {
        const accessKeyId = readEnv("AWS_ACCESS_KEY_ID")
        const secretAccessKey = readEnv("AWS_SECRET_ACCESS_KEY")
        if (!accessKeyId || !secretAccessKey) {
          throw new Error(
            "SES_APP_AUTH_MODE=accessKey requires AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY",
          )
        }
      }
      return ping(
        \`https://email.\${region}.amazonaws.com/\`,
        { method: "GET" },
        (status) => status > 0,
      )
    },
  },
  twilio: {
    title: "Twilio",
    icon: "📱",
    envKeys: [
      "TWILIO_ACCOUNT_SID",
      "TWILIO_AUTH_TOKEN",
      "TWILIO_PHONE_NUMBER",
    ],
    requiredAny: [],
    requiredAll: [
      "TWILIO_ACCOUNT_SID",
      "TWILIO_AUTH_TOKEN",
      "TWILIO_PHONE_NUMBER",
    ],
    probe: async () => {
      const accountSid = readEnv("TWILIO_ACCOUNT_SID")
      const authToken = readEnv("TWILIO_AUTH_TOKEN")
      if (!accountSid || !authToken) {
        throw new Error("Twilio account SID or auth token is not set")
      }
      const basic = Buffer.from(\`\${accountSid}:\${authToken}\`).toString("base64")
      return ping(
        \`https://api.twilio.com/2010-04-01/Accounts/\${accountSid}.json\`,
        {
          headers: { Authorization: \`Basic \${basic}\` },
        },
        (status) => status >= 200 && status < 300,
      )
    },
  },
  telnyx: {
    title: "Telnyx",
    icon: "☎️",
    envKeys: [
      "TELNYX_API_KEY",
      "TELNYX_PHONE_NUMBER",
      "TELNYX_MESSAGING_PROFILE_ID",
    ],
    requiredAny: [],
    requiredAll: ["TELNYX_API_KEY", "TELNYX_PHONE_NUMBER"],
    probe: async () => {
      const apiKey = readEnv("TELNYX_API_KEY")
      if (!apiKey) {
        throw new Error("TELNYX_API_KEY is not set")
      }
      return ping(
        "https://api.telnyx.com/v2/available_phone_numbers?filter[limit]=1",
        {
          headers: { Authorization: \`Bearer \${apiKey}\` },
        },
        (status) => status >= 200 && status < 300,
      )
    },
  },
  betterstack: {
    title: "Better Stack",
    icon: "📡",
    envKeys: [
      "BETTERSTACK_MONITOR_ID",
      "BETTERSTACK_MONITOR_URL",
      "NEXT_PUBLIC_BETTER_STACK_SOURCE_TOKEN",
      "NEXT_PUBLIC_BETTER_STACK_INGESTING_URL",
    ],
    requiredAny: [
      "BETTERSTACK_MONITOR_ID",
      "NEXT_PUBLIC_BETTER_STACK_SOURCE_TOKEN",
      "NEXT_PUBLIC_BETTER_STACK_INGESTING_URL",
    ],
    requiredAll: [],
    probe: async () => {
      const ingesting = readEnv("NEXT_PUBLIC_BETTER_STACK_INGESTING_URL")
      if (ingesting) {
        return ping(ingesting, { method: "GET" }, (status) => status > 0)
      }
      return ping(
        "https://uptime.betterstack.com",
        { method: "GET" },
        (status) => status >= 200 && status < 500,
      )
    },
  },
  turso: {
    title: "Turso",
    icon: "🗄️",
    envKeys: ["TURSO_DATABASE_URL", "TURSO_AUTH_TOKEN"],
    requiredAny: [],
    requiredAll: ["TURSO_DATABASE_URL", "TURSO_AUTH_TOKEN"],
    probe: async () => {
      const databaseUrl = readEnv("TURSO_DATABASE_URL")
      const authToken = readEnv("TURSO_AUTH_TOKEN")
      if (!databaseUrl || !authToken) {
        throw new Error("Turso database URL or auth token is not set")
      }
      return ping(
        \`\${tursoHttpUrl(databaseUrl)}/v2/pipeline\`,
        {
          method: "POST",
          headers: {
            Authorization: \`Bearer \${authToken}\`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            requests: [{ type: "execute", stmt: { sql: "SELECT 1" } }],
          }),
        },
        (status) => status >= 200 && status < 300,
      )
    },
  },
  grafana: {
    title: "Grafana Cloud",
    icon: "📈",
    envKeys: [
      "GRAFANA_OTLP_ENDPOINT",
      "GRAFANA_OTLP_HEADERS",
      "OTEL_SERVICE_NAME",
    ],
    requiredAny: [],
    requiredAll: ["GRAFANA_OTLP_ENDPOINT", "GRAFANA_OTLP_HEADERS"],
    probe: async () => {
      const endpoint = readEnv("GRAFANA_OTLP_ENDPOINT")
      const headers = readEnv("GRAFANA_OTLP_HEADERS")
      if (!endpoint || !headers) {
        throw new Error("Grafana OTLP endpoint or headers are not set")
      }
      return pingOtlp(endpoint, headers, "startup-check grafana")
    },
  },
  newrelic: {
    title: "New Relic",
    icon: "🛰️",
    envKeys: [
      "NEW_RELIC_OTLP_ENDPOINT",
      "NEW_RELIC_OTLP_HEADERS",
      "NEW_RELIC_LICENSE_KEY",
      "OTEL_SERVICE_NAME",
    ],
    requiredAny: ["NEW_RELIC_OTLP_HEADERS", "NEW_RELIC_LICENSE_KEY"],
    requiredAll: ["NEW_RELIC_OTLP_ENDPOINT"],
    probe: async () => {
      const endpoint = readEnv("NEW_RELIC_OTLP_ENDPOINT")
      const headers = readEnv("NEW_RELIC_OTLP_HEADERS")
        ?? (readEnv("NEW_RELIC_LICENSE_KEY")
          ? \`api-key=\${encodeURIComponent(readEnv("NEW_RELIC_LICENSE_KEY") ?? "")}\`
          : undefined)
      if (!endpoint || !headers) {
        throw new Error("New Relic OTLP endpoint or ingest key is not set")
      }
      return pingOtlp(endpoint, headers, "startup-check newrelic")
    },
  },
  datadog: {
    title: "Datadog",
    icon: "🐶",
    envKeys: ["DATADOG_OTLP_ENDPOINT", "DATADOG_OTLP_HEADERS"],
    requiredAny: [],
    requiredAll: ["DATADOG_OTLP_ENDPOINT", "DATADOG_OTLP_HEADERS"],
    probe: async () => {
      const endpoint = readEnv("DATADOG_OTLP_ENDPOINT")
      const headers = readEnv("DATADOG_OTLP_HEADERS")
      if (!endpoint || !headers) {
        throw new Error("Datadog OTLP endpoint or headers are not set")
      }
      return pingOtlp(endpoint, headers, "startup-check datadog")
    },
  },
  clerk: {
    title: "Clerk",
    icon: "🔐",
    envKeys: ["NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "CLERK_SECRET_KEY"],
    requiredAny: [],
    requiredAll: ["NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "CLERK_SECRET_KEY"],
    probe: async () => {
      const secretKey = readEnv("CLERK_SECRET_KEY")
      if (!secretKey) {
        throw new Error("CLERK_SECRET_KEY is not set")
      }
      return ping(
        "https://api.clerk.com/v1/instance",
        { headers: { Authorization: "Bearer " + secretKey } },
        (status) => status >= 200 && status < 300,
      )
    },
  },
  stripe: {
    title: "Stripe",
    icon: "💳",
    envKeys: ["STRIPE_SECRET_KEY", "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY"],
    requiredAny: ["STRIPE_SECRET_KEY"],
    requiredAll: [],
    probe: async () => {
      const secretKey = readEnv("STRIPE_SECRET_KEY")
      if (!secretKey) {
        throw new Error("STRIPE_SECRET_KEY is not set")
      }
      return ping(
        "https://api.stripe.com/v1/account",
        { headers: { Authorization: "Bearer " + secretKey } },
        (status) => status >= 200 && status < 300,
      )
    },
  },
  supabase: {
    title: "Supabase",
    icon: "🟩",
    envKeys: ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY"],
    requiredAny: ["NEXT_PUBLIC_SUPABASE_URL"],
    requiredAll: ["NEXT_PUBLIC_SUPABASE_ANON_KEY"],
    probe: async () => {
      const url = readEnv("NEXT_PUBLIC_SUPABASE_URL")
      const key = readEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY")
      if (!url || !key) {
        throw new Error("Supabase URL or anon key is not set")
      }
      return ping(
        url.replace(/\\/+$/, "") + "/auth/v1/settings",
        { headers: { apikey: key } },
        (status) => status >= 200 && status < 300,
      )
    },
  },
  neon: {
    title: "Neon Postgres",
    icon: "🗄️",
    envKeys: ["DATABASE_URL", "NEON_DATABASE_NAME"],
    requiredAny: ["DATABASE_URL"],
    requiredAll: [],
    probe: async () => {
      const databaseUrl = readEnv("DATABASE_URL")
      if (!databaseUrl?.startsWith("postgres")) {
        throw new Error("DATABASE_URL is not a Postgres connection string")
      }
      const moduleName = "@neondatabase/" + "serverless"
      const { neon } = await import(moduleName)
      const sql = neon(databaseUrl)
      const result = await sql\`SELECT 1 AS connected\`
      if (!Array.isArray(result) || result.length === 0) {
        throw new Error("Neon SELECT 1 returned no rows")
      }
      return "Neon Postgres responded to SELECT 1"
    },
  },
  upstash: {
    title: "Upstash Redis",
    icon: "⚡",
    envKeys: ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"],
    requiredAny: ["UPSTASH_REDIS_REST_URL"],
    requiredAll: ["UPSTASH_REDIS_REST_TOKEN"],
    probe: async () => {
      const url = readEnv("UPSTASH_REDIS_REST_URL")
      const token = readEnv("UPSTASH_REDIS_REST_TOKEN")
      if (!url || !token) {
        throw new Error("Upstash REST URL or token is not set")
      }
      return ping(
        url.replace(/\\/$/, "") + "/ping",
        { headers: { Authorization: "Bearer " + token } },
        (status) => status >= 200 && status < 300,
      )
    },
  },
  s3: {
    title: "Amazon S3",
    icon: "🪣",
    envKeys: [
      "AWS_REGION",
      "S3_BUCKET_NAME",
      "S3_APP_AUTH_MODE",
      "AWS_ACCESS_KEY_ID",
      "AWS_SECRET_ACCESS_KEY",
      "AWS_PROFILE",
    ],
    requiredAny: ["S3_BUCKET_NAME"],
    requiredAll: ["AWS_REGION"],
    probe: async () => {
      const region = readEnv("AWS_REGION")
      const bucketName = readEnv("S3_BUCKET_NAME")
      const authMode = readEnv("S3_APP_AUTH_MODE") ?? "default"
      if (!region || !bucketName) {
        throw new Error("AWS_REGION or S3_BUCKET_NAME is not set")
      }
      if (authMode === "accessKey"
        && (!readEnv("AWS_ACCESS_KEY_ID") || !readEnv("AWS_SECRET_ACCESS_KEY"))) {
        throw new Error(
          "S3_APP_AUTH_MODE=accessKey requires AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY",
        )
      }
      const { HeadBucketCommand, S3Client } = await import("@aws-sdk/client-s3")
      const client = new S3Client({ region })
      await client.send(new HeadBucketCommand({ Bucket: bucketName }))
      return \`S3 bucket \${bucketName} responded to HeadBucket\`
    },
  },
}

/**
 * Logs env + connectivity for every requested platform, then throws if any check failed.
 */
export async function runStartupChecks(): Promise<void> {
  if (process.env.SKIP_STARTUP_CHECKS === "1" || process.env.SKIP_STARTUP_CHECKS === "true") {
    console.log(paint(ANSI.yellow, "  ⚠   Startup checks skipped (SKIP_STARTUP_CHECKS)"))
    return
  }

  const divider = paint(ANSI.dim, "────────────────────────────────────────────")
  console.log("")
  console.log(divider)
  console.log(\`  \${paint(ANSI.bold + ANSI.cyan, "🚀  Startup checks")}\`)
  console.log(paint(ANSI.dim, "  Validating configured platforms before serving traffic"))
  console.log(divider)

  const failures: string[] = []

  for (const id of startupPlatforms) {
    const spec = platformChecks[id]
    if (!spec) {
      continue
    }

    logLine(spec.icon, ANSI.magenta, spec.title, "checking environment and connectivity")

    for (const key of spec.envKeys) {
      const value = readEnv(key)
      if (value) {
        logLine("🔐", ANSI.cyan, key, obfuscateSecret(value))
      } else if (spec.requiredAll.includes(key)
        || (spec.requiredAny.includes(key) && !firstEnv(spec.requiredAny))) {
        logLine("🔐", ANSI.red, key, "missing")
      } else {
        logLine("🔐", ANSI.yellow, key, "not set")
      }
    }

    const missingAll = spec.requiredAll.filter((key) => !readEnv(key))
    const missingAny = spec.requiredAny.length > 0 && !firstEnv(spec.requiredAny)
    if (missingAll.length > 0 || missingAny) {
      const detail = missingAll.length > 0
        ? \`missing \${missingAll.join(", ")}\`
        : \`missing \${spec.requiredAny.join(" or ")}\`
      logLine("✖", ANSI.red, spec.title, detail)
      failures.push(\`\${spec.title}: \${detail}\`)
      continue
    }

    try {
      const detail = await spec.probe()
      logLine("✔", ANSI.green, spec.title, \`connected (\${detail})\`)
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      logLine("✖", ANSI.red, spec.title, detail)
      failures.push(\`\${spec.title}: \${detail}\`)
    }
  }

  console.log(divider)
  if (failures.length > 0) {
    console.log(\`  \${paint(ANSI.bold + ANSI.red, "❌  Startup checks failed")}\`)
    for (const failure of failures) {
      console.log(paint(ANSI.red, \`     • \${failure}\`))
    }
    console.log(divider)
    console.log("")
    throw new Error(\`Startup checks failed: \${failures.join("; ")}\`)
  }

  console.log(\`  \${paint(ANSI.bold + ANSI.green, "✅  All platforms ready")}\`)
  console.log(divider)
  console.log("")
}
`
}

/**
 * Insert startup call.
 */
function insertStartupCall(sourceText: string, checksModule: string): string {
  if (sourceText.includes("runStartupChecks")) {
    return sourceText
  }

  const project = new Project({
    useInMemoryFileSystem: true,
    compilerOptions: {
      allowJs: true,
      esModuleInterop: true,
    },
  })
  const sourceFile = project.createSourceFile("instrumentation.ts", sourceText, { overwrite: true })
  const call = `if (process.env.NEXT_RUNTIME !== "edge") {
    const { runStartupChecks } = await import("${checksModule}")
    await runStartupChecks()
  }`

  const registerFn = sourceFile.getFunctions().find((fn) => fn.getName() === "register")
  if (registerFn) {
    if (!registerFn.isAsync()) {
      registerFn.setIsAsync(true)
    }
    const body = registerFn.getBody()
    if (body && body.isKind(SyntaxKind.Block)) {
      registerFn.insertStatements(0, call)
      return `${sourceFile.getFullText().trimEnd()}\n`
    }
  }

  sourceFile.addStatements(`
export async function register(): Promise<void> {
  ${call}
}
`)
  return `${sourceFile.getFullText().trimEnd()}\n`
}

/**
 * Insert otel call.
 */
function insertOtelCall(sourceText: string, otelModule: string): string {
  if (sourceText.includes("registerOTelFromEnv")) {
    return sourceText
  }

  const project = new Project({
    useInMemoryFileSystem: true,
    compilerOptions: {
      allowJs: true,
      esModuleInterop: true,
    },
  })
  const sourceFile = project.createSourceFile("instrumentation.ts", sourceText, { overwrite: true })
  const call = `if (process.env.NEXT_RUNTIME === "nodejs") {
    const { registerOTelFromEnv } = await import("${otelModule}")
    registerOTelFromEnv()
  }`

  const registerFn = sourceFile.getFunctions().find((fn) => fn.getName() === "register")
  if (registerFn) {
    if (!registerFn.isAsync()) {
      registerFn.setIsAsync(true)
    }
    const body = registerFn.getBody()
    if (body && body.isKind(SyntaxKind.Block)) {
      registerFn.insertStatements(0, call)
      return `${sourceFile.getFullText().trimEnd()}\n`
    }
  }

  sourceFile.addStatements(`
export async function register(): Promise<void> {
  ${call}
}
`)
  return `${sourceFile.getFullText().trimEnd()}\n`
}

/**
 * Writes startup check modules and wires Next.js instrumentation.ts.
 */
export async function injectStartupChecks(
  targetDir: string,
  platforms: ServiceId[],
): Promise<void> {
  if (platforms.length === 0) {
    return
  }

  const layout = resolveStartupPathLayout(targetDir)
  const platformsPath = join(layout.libDir, "startup-platforms.ts")
  const checksPath = join(layout.libDir, "startup-checks.ts")
  const existingPlatforms = existsSync(join(targetDir, platformsPath))
    ? parseStartupPlatformsSource(readFileSync(join(targetDir, platformsPath), "utf8"))
    : []
  const merged = mergeStartupPlatforms(existingPlatforms, platforms)

  writeBoilerplate(
    targetDir,
    platformsPath,
    buildStartupPlatformsSource(merged),
    true,
  )
  writeBoilerplate(
    targetDir,
    checksPath,
    buildStartupChecksSource(),
    true,
  )

  const sentry = merged.includes("sentry")
    || existsSync(join(targetDir, "sentry.server.config.ts"))
  const otel = merged.includes("grafana")
    || merged.includes("newrelic")
    || existsSync(join(targetDir, join(layout.libDir, "otel.ts")))
  const instrumentationFull = join(targetDir, layout.instrumentationFile)

  if (!existsSync(instrumentationFull)) {
    writeBoilerplate(
      targetDir,
      layout.instrumentationFile,
      buildInstrumentationSource(layout, sentry, otel),
      true,
    )
    logger.success("Injected Next.js startup connectivity checks")
    return
  }

  const current = readFileSync(instrumentationFull, "utf8")
  let next = current
  if (!next.includes("runStartupChecks")) {
    next = insertStartupCall(next, layout.checksModule)
  }
  if (otel && !next.includes("registerOTelFromEnv")) {
    next = insertOtelCall(next, layout.otelModule)
  }
  if (next === current) {
    logger.debug("Startup checks already registered in instrumentation.ts")
    return
  }

  writeBoilerplate(
    targetDir,
    layout.instrumentationFile,
    next,
    true,
  )
  logger.success("Wired startup connectivity checks into instrumentation.ts")
}
