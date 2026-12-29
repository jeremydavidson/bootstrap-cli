import { join } from "node:path"

import type { DeploymentEnvironment, OtelSignalsConfig } from "../config/schema.js"
import { writeBoilerplate } from "./ast.js"
import { readEnvFile, resolveEnvPath, upsertEnvVars } from "./env.js"
import { resolveStartupPathLayout } from "./startup-checks.js"

/**
 * npm packages required by the shared OpenTelemetry injection module.
 */
export const OTEL_PACKAGES = [
  "@opentelemetry/api@~1.9.1",
  "@opentelemetry/api-logs@<0.300.0",
  "@opentelemetry/core@^2",
  "@opentelemetry/exporter-logs-otlp-http@<0.300.0",
  "@opentelemetry/exporter-metrics-otlp-http@<0.300.0",
  "@opentelemetry/exporter-trace-otlp-http@<0.300.0",
  "@opentelemetry/instrumentation@<0.300.0",
  "@opentelemetry/resources@^2",
  "@opentelemetry/sdk-logs@<0.300.0",
  "@opentelemetry/sdk-metrics@^2",
  "@opentelemetry/sdk-trace-base@^2",
  "@vercel/otel",
]

/**
 * New Relic data center region for OTLP and NerdGraph endpoints.
 */
export type NewRelicRegion = "us" | "eu" | "jp"

/**
 * OTLP signal kinds posted during validation.
 */
export type OtlpSignal = "traces" | "logs" | "metrics"

/**
 * Options for writing shared OTLP environment variables into the target app.
 */
export interface SyncSharedOtlpEnvOptions {
  serviceName: string
  serviceNamespace: string
  deploymentEnvironment: string
  exportLogs?: boolean
  exportMetrics?: boolean
  captureConsoleLogs?: boolean
}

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
 * Resolves an OTLP/HTTP signal URL from a vendor base endpoint.
 */
export function otlpSignalUrl(endpoint: string, signal: OtlpSignal): string {
  const trimmed = endpoint.replace(/\/$/, "")
  const suffix = `/v1/${signal}`
  if (trimmed.endsWith(suffix)) {
    return trimmed
  }
  return `${trimmed}${suffix}`
}

/**
 * Resolves the OTLP/HTTP traces URL from a vendor base endpoint.
 */
export function otlpTracesUrl(endpoint: string): string {
  return otlpSignalUrl(endpoint, "traces")
}

/**
 * Resolves the OTLP/HTTP logs URL from a vendor base endpoint.
 */
export function otlpLogsUrl(endpoint: string): string {
  return otlpSignalUrl(endpoint, "logs")
}

/**
 * Resolves the OTLP/HTTP metrics URL from a vendor base endpoint.
 */
export function otlpMetricsUrl(endpoint: string): string {
  return otlpSignalUrl(endpoint, "metrics")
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
 * Builds the OTEL_RESOURCE_ATTRIBUTES bag used by Grafana and New Relic.
 */
export function buildOtelResourceAttributes(options: {
  serviceNamespace: string
  deploymentEnvironment: string
}): string {
  return [
    `service.namespace=${options.serviceNamespace}`,
    `deployment.environment=${options.deploymentEnvironment}`,
    `deployment.environment.name=${options.deploymentEnvironment}`,
    "telemetry.sdk.language=nodejs",
  ].join(",")
}

/**
 * Otlp resource attributes.
 */
function otlpResourceAttributes(
  serviceName: string,
  extra?: Record<string, string>,
): Array<{ key: string; value: { stringValue: string } }> {
  const attributes: Record<string, string> = {
    "service.name": serviceName,
    "telemetry.sdk.language": "nodejs",
    ...extra,
  }
  return Object.entries(attributes).map(([key, value]) => ({
    key,
    value: { stringValue: value },
  }))
}

/**
 * Random hex.
 */
function randomHex(byteLength: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(byteLength))
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")
}

/**
 * Builds a tiny OTLP JSON ExportTraceServiceRequest for fetch-only probes.
 */
export function buildOtlpJsonTrace(
  name: string,
  serviceName: string,
  proof: string,
  extraResource?: Record<string, string>,
): string {
  const startNs = String(BigInt(Date.now()) * 1_000_000n)
  const endNs = String(BigInt(Date.now()) * 1_000_000n + 12_000_000n)
  const traceId = randomHex(16)
  const spanId = randomHex(8)
  return JSON.stringify({
    resourceSpans: [
      {
        resource: {
          attributes: otlpResourceAttributes(serviceName, extraResource),
        },
        scopeSpans: [
          {
            scope: { name: "bootstrap-cli" },
            spans: [
              {
                traceId,
                spanId,
                name,
                kind: 2,
                startTimeUnixNano: startNs,
                endTimeUnixNano: endNs,
                attributes: [
                  { key: "proof", value: { stringValue: proof } },
                  { key: "http.request.method", value: { stringValue: "GET" } },
                  { key: "http.route", value: { stringValue: "/" } },
                  { key: "http.response.status_code", value: { intValue: 200 } },
                ],
              },
            ],
          },
        ],
      },
    ],
  })
}

/**
 * Builds a tiny OTLP JSON ExportLogsServiceRequest for fetch-only probes.
 */
export function buildOtlpJsonLog(
  body: string,
  serviceName: string,
  proof: string,
  extraResource?: Record<string, string>,
): string {
  const timeNs = String(BigInt(Date.now()) * 1_000_000n)
  return JSON.stringify({
    resourceLogs: [
      {
        resource: {
          attributes: otlpResourceAttributes(serviceName, extraResource),
        },
        scopeLogs: [
          {
            scope: { name: "bootstrap-cli" },
            logRecords: [
              {
                timeUnixNano: timeNs,
                observedTimeUnixNano: timeNs,
                severityNumber: 9,
                severityText: "INFO",
                body: { stringValue: body },
                attributes: [
                  { key: "proof", value: { stringValue: proof } },
                ],
                traceId: randomHex(16),
                spanId: randomHex(8),
              },
            ],
          },
        ],
      },
    ],
  })
}

/**
 * Builds a tiny OTLP JSON ExportMetricsServiceRequest for fetch-only probes.
 */
export function buildOtlpJsonMetric(
  serviceName: string,
  proof: string,
  extraResource?: Record<string, string>,
): string {
  const startNs = String(BigInt(Date.now()) * 1_000_000n - 12_000_000n)
  const timeNs = String(BigInt(Date.now()) * 1_000_000n)
  return JSON.stringify({
    resourceMetrics: [
      {
        resource: {
          attributes: otlpResourceAttributes(serviceName, extraResource),
        },
        scopeMetrics: [
          {
            scope: { name: "bootstrap-cli" },
            metrics: [
              {
                name: "http.server.request.duration",
                description: "Duration of HTTP server requests",
                unit: "s",
                histogram: {
                  aggregationTemporality: 2,
                  dataPoints: [
                    {
                      attributes: [
                        { key: "proof", value: { stringValue: proof } },
                        { key: "http.request.method", value: { stringValue: "GET" } },
                        { key: "http.route", value: { stringValue: "/" } },
                        {
                          key: "http.response.status_code",
                          value: { intValue: 200 },
                        },
                      ],
                      startTimeUnixNano: startNs,
                      timeUnixNano: timeNs,
                      count: "1",
                      sum: 0.012,
                      bucketCounts: ["0", "1", "0", "0", "0"],
                      explicitBounds: [0.005, 0.01, 0.025, 0.05],
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
    ],
  })
}

/**
 * Outcome of posting a single OTLP/HTTP JSON payload.
 */
export interface OtlpPostResult {
  ok: boolean
  status: number
  body: string
  url: string
}

/**
 * Post otlp json.
 */
async function postOtlpJson(
  url: string,
  headers: string,
  body: string,
): Promise<OtlpPostResult> {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...parseOtlpHeaders(headers),
    },
    body,
  })
  const text = await response.text()
  return {
    ok: response.ok,
    status: response.status,
    body: text,
    url,
  }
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
  extraResource?: Record<string, string>
}): Promise<OtlpPostResult> {
  return postOtlpJson(
    otlpTracesUrl(options.endpoint),
    options.headers,
    buildOtlpJsonTrace(
      options.name,
      options.serviceName,
      options.proof,
      options.extraResource,
    ),
  )
}

/**
 * Posts an OTLP JSON log record.
 */
export async function postOtlpJsonLog(options: {
  endpoint: string
  headers: string
  body: string
  serviceName: string
  proof: string
  extraResource?: Record<string, string>
}): Promise<OtlpPostResult> {
  return postOtlpJson(
    otlpLogsUrl(options.endpoint),
    options.headers,
    buildOtlpJsonLog(
      options.body,
      options.serviceName,
      options.proof,
      options.extraResource,
    ),
  )
}

/**
 * Posts an OTLP JSON HTTP-duration histogram point.
 */
export async function postOtlpJsonMetric(options: {
  endpoint: string
  headers: string
  serviceName: string
  proof: string
  extraResource?: Record<string, string>
}): Promise<OtlpPostResult> {
  return postOtlpJson(
    otlpMetricsUrl(options.endpoint),
    options.headers,
    buildOtlpJsonMetric(
      options.serviceName,
      options.proof,
      options.extraResource,
    ),
  )
}

/**
 * Posts traces plus optional logs and metrics, then summarizes the ingest results.
 */
export async function postOtlpJsonSignals(options: {
  endpoint: string
  headers: string
  name: string
  serviceName: string
  proof: string
  extraResource?: Record<string, string>
  logs?: boolean
  metrics?: boolean
}): Promise<{ success: boolean; details: string }> {
  const parts: string[] = []
  const traces = await postOtlpJsonTrace(options)
  parts.push(`traces HTTP ${String(traces.status)}`)
  if (!traces.ok) {
    return {
      success: false,
      details: `OTLP traces returned ${String(traces.status)}: ${traces.body.slice(0, 160)}`,
    }
  }

  if (options.logs !== false) {
    const logs = await postOtlpJsonLog({
      ...options,
      body: options.name,
    })
    parts.push(`logs HTTP ${String(logs.status)}`)
    if (!logs.ok) {
      return {
        success: false,
        details: `OTLP logs returned ${String(logs.status)}: ${logs.body.slice(0, 160)}`,
      }
    }
  }

  if (options.metrics !== false) {
    const metrics = await postOtlpJsonMetric(options)
    parts.push(`metrics HTTP ${String(metrics.status)}`)
    if (!metrics.ok) {
      return {
        success: false,
        details: `OTLP metrics returned ${String(metrics.status)}: ${metrics.body.slice(0, 160)}`,
      }
    }
  }

  return {
    success: true,
    details: `Dispatched OTLP ${parts.join(", ")}`,
  }
}

/**
 * Prompts for OpenTelemetry resource attributes and which signals to export.
 */
export async function promptOtelSignals(defaults: {
  serviceName?: string
  serviceNamespace?: string
}): Promise<OtelSignalsConfig> {
  const { confirm, select, text } = await import("@clack/prompts")
  const serviceNameResult = await text({
    message: "OpenTelemetry service.name",
    initialValue: defaults.serviceName ?? "next-app",
  })
  if (typeof serviceNameResult !== "string") {
    throw new Error("Cancelled")
  }
  const serviceName = serviceNameResult.trim() || "next-app"

  const namespaceResult = await text({
    message: "OpenTelemetry service.namespace",
    initialValue: defaults.serviceNamespace ?? serviceName,
  })
  if (typeof namespaceResult !== "string") {
    throw new Error("Cancelled")
  }
  const serviceNamespace = namespaceResult.trim() || serviceName

  const environment = await select({
    message: "Deployment environment (deployment.environment)",
    options: [
      { value: "development", label: "development" },
      { value: "preview", label: "preview / staging" },
      { value: "production", label: "production" },
    ],
    initialValue: "development",
  })
  if (typeof environment !== "string") {
    throw new Error("Cancelled")
  }

  const exportLogs = await confirm({
    message: "Export logs over OTLP (Grafana Loki / New Relic Logs)?",
    initialValue: true,
  })
  if (typeof exportLogs !== "boolean") {
    throw new Error("Cancelled")
  }

  const exportMetrics = await confirm({
    message: "Export metrics over OTLP (helps APM / Application Observability)?",
    initialValue: true,
  })
  if (typeof exportMetrics !== "boolean") {
    throw new Error("Cancelled")
  }

  let captureConsoleLogs = false
  if (exportLogs) {
    const capture = await confirm({
      message: "Forward console.log / info / warn / error to OTLP logs?",
      initialValue: true,
    })
    if (typeof capture !== "boolean") {
      throw new Error("Cancelled")
    }
    captureConsoleLogs = capture
  }

  const deploymentEnvironment: DeploymentEnvironment = environment === "preview"
    || environment === "production"
    ? environment
    : "development"

  return {
    serviceName,
    serviceNamespace,
    deploymentEnvironment,
    exportLogs,
    exportMetrics,
    captureConsoleLogs,
  }
}

/**
 * Shared Next.js OTel bootstrap used by Grafana and New Relic adapters.
 */
export function buildOtelSource(): string {
  return `import { context, metrics, SpanKind } from "@opentelemetry/api"
import { logs, SeverityNumber } from "@opentelemetry/api-logs"
import { ExportResultCode, type ExportResult } from "@opentelemetry/core"
import { OTLPLogExporter } from "@opentelemetry/exporter-logs-otlp-http"
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-http"
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http"
import { BatchLogRecordProcessor } from "@opentelemetry/sdk-logs"
import { PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics"
import type { ReadableSpan, SpanExporter, SpanProcessor } from "@opentelemetry/sdk-trace-base"
import { registerOTel } from "@vercel/otel"

function readEnv(name: string): string {
  return (process.env[name] ?? "").trim()
}

function envEnabled(name: string, fallback: boolean): boolean {
  const value = readEnv(name).toLowerCase()
  if (value === "false" || value === "0") {
    return false
  }
  if (value === "true" || value === "1") {
    return true
  }
  return fallback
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
  return trimmed + suffix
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

function vendorPairs(): Array<{ endpoint: string; headers: string }> {
  return [
    {
      endpoint: readEnv("GRAFANA_OTLP_ENDPOINT"),
      headers: readEnv("GRAFANA_OTLP_HEADERS"),
    },
    {
      endpoint: readEnv("NEW_RELIC_OTLP_ENDPOINT"),
      headers: readEnv("NEW_RELIC_OTLP_HEADERS"),
    },
    {
      endpoint: readEnv("DATADOG_OTLP_ENDPOINT"),
      headers: readEnv("DATADOG_OTLP_HEADERS"),
    },
  ].filter((pair) => pair.endpoint.length > 0 && pair.headers.length > 0)
}

function traceExporters(): OTLPTraceExporter[] {
  return vendorPairs().map((pair) => new OTLPTraceExporter({
    url: otlpSignalUrl(pair.endpoint, "traces"),
    headers: parseOtlpHeaders(pair.headers),
  }))
}

function logProcessors(): BatchLogRecordProcessor[] {
  return vendorPairs().map((pair) => new BatchLogRecordProcessor({
    exporter: new OTLPLogExporter({
      url: otlpSignalUrl(pair.endpoint, "logs"),
      headers: parseOtlpHeaders(pair.headers),
    }),
  }))
}

function metricReaders(): PeriodicExportingMetricReader[] {
  return vendorPairs().map((pair) => new PeriodicExportingMetricReader({
    exporter: new OTLPMetricExporter({
      url: otlpSignalUrl(pair.endpoint, "metrics"),
      headers: parseOtlpHeaders(pair.headers),
    }),
    exportIntervalMillis: 15000,
  }))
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

function hrDurationSeconds(span: ReadableSpan): number {
  const start = span.startTime
  const end = span.endTime
  return (end[0] - start[0]) + (end[1] - start[1]) / 1e9
}

function spanString(span: ReadableSpan, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = span.attributes[key]
    if (typeof value === "string" && value.length > 0) {
      return value
    }
  }
  return undefined
}

function spanNumber(span: ReadableSpan, keys: string[]): number | undefined {
  for (const key of keys) {
    const value = span.attributes[key]
    if (typeof value === "number") {
      return value
    }
  }
  return undefined
}

class HttpSpanMetricsProcessor implements SpanProcessor {
  onStart(_span: ReadableSpan): void {
    return
  }

  onEnd(span: ReadableSpan): void {
    if (span.kind !== SpanKind.SERVER && span.kind !== SpanKind.CLIENT) {
      return
    }
    const duration = hrDurationSeconds(span)
    if (!Number.isFinite(duration) || duration < 0) {
      return
    }
    const meter = metrics.getMeter("http")
    const name = span.kind === SpanKind.SERVER
      ? "http.server.request.duration"
      : "http.client.request.duration"
    const histogram = meter.createHistogram(name, { unit: "s" })
    const method = spanString(span, ["http.request.method", "http.method"]) ?? "GET"
    const route = spanString(span, ["http.route", "http.target", "url.path"]) ?? span.name
    const status = spanNumber(span, ["http.response.status_code", "http.status_code"]) ?? 0
    histogram.record(duration, {
      "http.request.method": method,
      "http.route": route,
      "http.response.status_code": status,
    })
  }

  shutdown(): Promise<void> {
    return Promise.resolve()
  }

  forceFlush(): Promise<void> {
    return Promise.resolve()
  }
}

function stringifyArg(value: unknown): string {
  if (typeof value === "string") {
    return value
  }
  if (value instanceof Error) {
    return value.stack ?? value.message
  }
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

function captureConsoleLogs(): void {
  const logger = logs.getLogger("console")
  let bridging = false
  const wrap = (
    method: "debug" | "log" | "info" | "warn" | "error",
    severityNumber: SeverityNumber,
    severityText: string,
  ): void => {
    const original = console[method].bind(console)
    console[method] = (...args: unknown[]) => {
      original(...args)
      if (bridging) {
        return
      }
      bridging = true
      try {
        logger.emit({
          severityNumber,
          severityText,
          body: args.map(stringifyArg).join(" "),
          attributes: {
            "code.function": method,
          },
          context: context.active(),
        })
      } finally {
        bridging = false
      }
    }
  }
  wrap("debug", SeverityNumber.DEBUG, "DEBUG")
  wrap("log", SeverityNumber.INFO, "INFO")
  wrap("info", SeverityNumber.INFO, "INFO")
  wrap("warn", SeverityNumber.WARN, "WARN")
  wrap("error", SeverityNumber.ERROR, "ERROR")
}

function observeRuntimeMetrics(): void {
  const meter = metrics.getMeter("process.runtime")
  meter.createObservableGauge("process.runtime.memory", { unit: "By" }).addCallback((result) => {
    const usage = process.memoryUsage()
    result.observe(usage.rss, { "process.runtime.memory.type": "rss" })
    result.observe(usage.heapUsed, { "process.runtime.memory.type": "heapUsed" })
  })
  meter.createObservableGauge("process.runtime.uptime", { unit: "s" }).addCallback((result) => {
    result.observe(process.uptime())
  })
}

/**
 * Starts the Vercel/Next.js OpenTelemetry SDK against Grafana and/or New Relic OTLP endpoints.
 */
export function registerOTelFromEnv(): void {
  if (process.env.NEXT_RUNTIME === "edge") {
    return
  }

  const serviceName = readEnv("OTEL_SERVICE_NAME") || "next-app"
  const attributes = {
    ...parseResourceAttributes(readEnv("OTEL_RESOURCE_ATTRIBUTES")),
    "telemetry.sdk.language": "nodejs",
    "service.instance.id": readEnv("VERCEL_REGION") || String(process.pid),
  }
  const exporters = traceExporters()
  const exportLogs = envEnabled("OTEL_LOGS_ENABLED", true)
  const exportMetrics = envEnabled("OTEL_METRICS_ENABLED", true)
  const captureConsole = envEnabled("OTEL_CAPTURE_CONSOLE", true)
  const logRecordProcessors = exportLogs ? logProcessors() : []
  const metricReaderList = exportMetrics ? metricReaders() : []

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
    spanProcessors: exportMetrics ? [new HttpSpanMetricsProcessor()] : [],
    logRecordProcessors: logRecordProcessors.length > 0 ? logRecordProcessors : undefined,
    metricReaders: metricReaderList.length > 0 ? metricReaderList : undefined,
  })

  if (exportMetrics) {
    observeRuntimeMetrics()
  }
  if (exportLogs && captureConsole) {
    captureConsoleLogs()
  }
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
 * Sets shared OTel env vars. Vendor OTLP URLs stay on GRAFANA_* / NEW_RELIC_* keys.
 */
export function syncSharedOtlpEnv(
  targetDir: string,
  options: SyncSharedOtlpEnvOptions | string,
  resourceAttributes?: string,
): void {
  const resolved: SyncSharedOtlpEnvOptions = typeof options === "string"
    ? {
      serviceName: options,
      serviceNamespace: "default",
      deploymentEnvironment: "development",
    }
    : options
  const existing = readEnvFile(resolveEnvPath(targetDir))
  const grafanaReady = Boolean(existing.GRAFANA_OTLP_ENDPOINT && existing.GRAFANA_OTLP_HEADERS)
  const newRelicReady = Boolean(existing.NEW_RELIC_OTLP_ENDPOINT && existing.NEW_RELIC_OTLP_HEADERS)
  const attributes = resourceAttributes
    ?? buildOtelResourceAttributes({
      serviceNamespace: resolved.serviceNamespace,
      deploymentEnvironment: resolved.deploymentEnvironment,
    })
  const updates: Record<string, string> = {
    OTEL_SERVICE_NAME: resolved.serviceName,
    OTEL_EXPORTER_OTLP_PROTOCOL: "http/protobuf",
    OTEL_RESOURCE_ATTRIBUTES: attributes,
    OTEL_LOGS_ENABLED: resolved.exportLogs === false ? "false" : "true",
    OTEL_METRICS_ENABLED: resolved.exportMetrics === false ? "false" : "true",
    OTEL_CAPTURE_CONSOLE: resolved.captureConsoleLogs === false ? "false" : "true",
  }
  if (grafanaReady && !newRelicReady && existing.GRAFANA_OTLP_ENDPOINT && existing.GRAFANA_OTLP_HEADERS) {
    updates.OTEL_EXPORTER_OTLP_ENDPOINT = existing.GRAFANA_OTLP_ENDPOINT
    updates.OTEL_EXPORTER_OTLP_HEADERS = existing.GRAFANA_OTLP_HEADERS
  } else if (newRelicReady && !grafanaReady && existing.NEW_RELIC_OTLP_ENDPOINT && existing.NEW_RELIC_OTLP_HEADERS) {
    updates.OTEL_EXPORTER_OTLP_ENDPOINT = existing.NEW_RELIC_OTLP_ENDPOINT
    updates.OTEL_EXPORTER_OTLP_HEADERS = existing.NEW_RELIC_OTLP_HEADERS
  }
  upsertEnvVars(targetDir, updates)
}
