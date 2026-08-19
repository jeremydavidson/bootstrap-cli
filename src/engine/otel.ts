import { join } from "node:path"

import { writeBoilerplate } from "./ast.js"
import { readEnvFile, resolveEnvPath, upsertEnvVars } from "./env.js"
import { resolveStartupPathLayout } from "./startup-checks.js"

export const OTEL_PACKAGES = [
  "@opentelemetry/api",
  "@opentelemetry/api-logs",
  "@opentelemetry/core",
  "@opentelemetry/exporter-trace-otlp-http",
  "@opentelemetry/instrumentation",
  "@opentelemetry/sdk-logs",
  "@opentelemetry/sdk-trace-base",
  "@vercel/otel",
]

export type NewRelicRegion = "us" | "eu" | "jp"

/**
 * Turns an OTLP header map into the `key=urlencoded(value)` env format.
 */
export function encodeOtlpHeaders(headers: Record<string, string>): string {
  return Object.entries(headers)
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join(",")
}

/**
 * Parses `OTEL_EXPORTER_OTLP_HEADERS`-style `key=value,key=value` strings.
 */
export function parseOtlpHeaders(raw: string): Record<string, string> {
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

/**
 * Resolves the OTLP/HTTP traces URL from a vendor base endpoint.
 */
export function otlpTracesUrl(endpoint: string): string {
  const trimmed = endpoint.replace(/\/$/, "")
  if (trimmed.endsWith("/v1/traces")) {
    return trimmed
  }
  return `${trimmed}/v1/traces`
}

/**
 * Appends `/otlp` to a Grafana Cloud gateway host when the connections API omits it.
 */
export function grafanaOtlpBaseUrl(otlpHttpUrl: string): string {
  const trimmed = otlpHttpUrl.replace(/\/$/, "")
  if (trimmed.endsWith("/otlp")) {
    return trimmed
  }
  return `${trimmed}/otlp`
}

/**
 * Builds Grafana Cloud OTLP Basic auth from the hosted metrics instance id and access-policy token.
 */
export function grafanaOtlpHeaders(instanceId: string, token: string): string {
  const credentials = Buffer.from(`${instanceId}:${token}`, "utf8").toString("base64")
  return encodeOtlpHeaders({
    Authorization: `Basic ${credentials}`,
  })
}

/**
 * Builds New Relic OTLP headers from an ingest license key.
 */
export function newRelicOtlpHeaders(licenseKey: string): string {
  return encodeOtlpHeaders({
    "api-key": licenseKey,
  })
}

/**
 * Returns the regional New Relic OTLP/HTTP base URL.
 */
export function newRelicOtlpEndpoint(region: NewRelicRegion): string {
  if (region === "eu") {
    return "https://otlp.eu01.nr-data.net"
  }
  if (region === "jp") {
    return "https://otlp.jp.nr-data.net"
  }
  return "https://otlp.nr-data.net"
}

/**
 * Returns the regional New Relic NerdGraph endpoint.
 */
export function newRelicNerdGraphUrl(region: NewRelicRegion): string {
  if (region === "eu") {
    return "https://api.eu.newrelic.com/graphql"
  }
  return "https://api.newrelic.com/graphql"
}

/**
 * Returns a New Relic APM overview URL for the account.
 */
export function newRelicDashboardUrl(
  region: NewRelicRegion,
  accountId: number,
): string {
  const origin = region === "eu"
    ? "https://one.eu.newrelic.com"
    : "https://one.newrelic.com"
  return `${origin}/nr1-core/apm-features/overview?account=${String(accountId)}`
}

/**
 * Lowercases and squeezes a string into Grafana Cloud access-policy name rules.
 */
export function sanitizeGrafanaResourceName(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
  return (slug || "app").slice(0, 200)
}

/**
 * Builds a tiny OTLP JSON ExportTraceServiceRequest for fetch-only probes.
 */
export function buildOtlpJsonTrace(
  name: string,
  serviceName: string,
  proof: string,
): string {
  const startNs = String(BigInt(Date.now()) * 1_000_000n)
  const endNs = String(BigInt(Date.now()) * 1_000_000n + 1_000_000n)
  return JSON.stringify({
    resourceSpans: [
      {
        resource: {
          attributes: [
            { key: "service.name", value: { stringValue: serviceName } },
          ],
        },
        scopeSpans: [
          {
            scope: { name: "bootstrap-cli" },
            spans: [
              {
                traceId: randomHex(16),
                spanId: randomHex(8),
                name,
                kind: 1,
                startTimeUnixNano: startNs,
                endTimeUnixNano: endNs,
                attributes: [
                  { key: "proof", value: { stringValue: proof } },
                ],
              },
            ],
          },
        ],
      },
    ],
  })
}

function randomHex(byteLength: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(byteLength))
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")
}

/**
 * Shared Next.js OTel bootstrap used by Grafana and New Relic adapters.
 */
export function buildOtelSource(): string {
  return `import { ExportResultCode, type ExportResult } from "@opentelemetry/core"
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http"
import type { ReadableSpan, SpanExporter } from "@opentelemetry/sdk-trace-base"
import { registerOTel } from "@vercel/otel"

function readEnv(name: string): string {
  return (process.env[name] ?? "").trim()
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

function otlpTracesUrl(endpoint: string): string {
  const trimmed = endpoint.replace(/\\/$/, "")
  if (trimmed.endsWith("/v1/traces")) {
    return trimmed
  }
  return \`\${trimmed}/v1/traces\`
}

function parseResourceAttributes(raw: string): Record<string, string> {
  const attributes: Record<string, string> = {}
  if (raw.length === 0) {
    return attributes
  }
  for (const part of raw.split(",")) {
    const index = part.indexOf("=")
    if (index <= 0) {
      continue
    }
    const key = part.slice(0, index).trim()
    const value = part.slice(index + 1).trim()
    if (key.length > 0 && value.length > 0) {
      attributes[key] = value
    }
  }
  return attributes
}

function exporterFromEnv(endpointKey: string, headersKey: string): OTLPTraceExporter | undefined {
  const endpoint = readEnv(endpointKey)
  const headersRaw = readEnv(headersKey)
  if (!endpoint || !headersRaw) {
    return undefined
  }
  return new OTLPTraceExporter({
    url: otlpTracesUrl(endpoint),
    headers: parseOtlpHeaders(headersRaw),
  })
}

class FanoutSpanExporter implements SpanExporter {
  private readonly exporters: SpanExporter[]

  constructor(exporters: SpanExporter[]) {
    this.exporters = exporters
  }

  export(
    spans: ReadableSpan[],
    resultCallback: (result: ExportResult) => void,
  ): void {
    if (this.exporters.length === 0) {
      resultCallback({ code: ExportResultCode.SUCCESS })
      return
    }

    const results: ExportResult[] = []
    let remaining = this.exporters.length
    for (const exporter of this.exporters) {
      exporter.export(spans, (result) => {
        results.push(result)
        remaining -= 1
        if (remaining === 0) {
          const failed = results.find((item) => item.code !== ExportResultCode.SUCCESS)
          resultCallback(failed ?? { code: ExportResultCode.SUCCESS })
        }
      })
    }
  }

  async shutdown(): Promise<void> {
    await Promise.all(this.exporters.map((exporter) => exporter.shutdown()))
  }

  async forceFlush(): Promise<void> {
    await Promise.all(
      this.exporters.map((exporter) =>
        exporter.forceFlush ? exporter.forceFlush() : Promise.resolve(),
      ),
    )
  }
}

/**
 * Starts the Vercel/Next.js OpenTelemetry SDK against Grafana and/or New Relic OTLP endpoints.
 */
export function registerOTelFromEnv(): void {
  if (process.env.NEXT_RUNTIME === "edge") {
    return
  }

  const serviceName = readEnv("OTEL_SERVICE_NAME") || "next-app"
  const attributes = parseResourceAttributes(readEnv("OTEL_RESOURCE_ATTRIBUTES"))
  const exporters = [
    exporterFromEnv("GRAFANA_OTLP_ENDPOINT", "GRAFANA_OTLP_HEADERS"),
    exporterFromEnv("NEW_RELIC_OTLP_ENDPOINT", "NEW_RELIC_OTLP_HEADERS"),
  ].filter((exporter): exporter is OTLPTraceExporter => exporter !== undefined)

  if (exporters.length === 0) {
    registerOTel({ serviceName, attributes })
    return
  }

  registerOTel({
    serviceName,
    attributes,
    traceExporter: exporters.length === 1
      ? exporters[0]
      : new FanoutSpanExporter(exporters),
  })
}
`
}

/**
 * Writes `lib/otel.ts` (or `src/lib/otel.ts`) used by instrumentation.ts.
 */
export function injectOtelModule(targetDir: string): void {
  const layout = resolveStartupPathLayout(targetDir)
  writeBoilerplate(
    targetDir,
    join(layout.libDir, "otel.ts"),
    buildOtelSource(),
    true,
  )
}

/**
 * Sets shared OTel env vars and copies a single vendor endpoint onto the standard OTEL_* keys.
 */
export function syncSharedOtlpEnv(
  targetDir: string,
  serviceName: string,
  resourceAttributes?: string,
): void {
  const existing = readEnvFile(resolveEnvPath(targetDir))
  const grafanaEndpoint = existing.GRAFANA_OTLP_ENDPOINT
  const grafanaHeaders = existing.GRAFANA_OTLP_HEADERS
  const newRelicEndpoint = existing.NEW_RELIC_OTLP_ENDPOINT
  const newRelicHeaders = existing.NEW_RELIC_OTLP_HEADERS
  const grafanaReady = Boolean(grafanaEndpoint && grafanaHeaders)
  const newRelicReady = Boolean(newRelicEndpoint && newRelicHeaders)
  const updates: Record<string, string> = {
    OTEL_SERVICE_NAME: serviceName,
    OTEL_EXPORTER_OTLP_PROTOCOL: "http/protobuf",
  }
  if (resourceAttributes) {
    updates.OTEL_RESOURCE_ATTRIBUTES = resourceAttributes
  }
  if (grafanaReady && !newRelicReady && grafanaEndpoint && grafanaHeaders) {
    updates.OTEL_EXPORTER_OTLP_ENDPOINT = grafanaEndpoint
    updates.OTEL_EXPORTER_OTLP_HEADERS = grafanaHeaders
  } else if (newRelicReady && !grafanaReady && newRelicEndpoint && newRelicHeaders) {
    updates.OTEL_EXPORTER_OTLP_ENDPOINT = newRelicEndpoint
    updates.OTEL_EXPORTER_OTLP_HEADERS = newRelicHeaders
  }
  upsertEnvVars(targetDir, updates)
}

/**
 * Posts an OTLP JSON span and returns a validation-style result.
 */
export async function postOtlpJsonTrace(options: {
  endpoint: string
  headers: string
  name: string
  serviceName: string
  proof: string
}): Promise<{ ok: boolean; status: number; body: string }> {
  const response = await fetch(otlpTracesUrl(options.endpoint), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...parseOtlpHeaders(options.headers),
    },
    body: buildOtlpJsonTrace(options.name, options.serviceName, options.proof),
  })
  const body = await response.text()
  return {
    ok: response.ok,
    status: response.status,
    body,
  }
}
