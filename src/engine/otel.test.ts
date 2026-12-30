import { mkdirSync, mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it, vi } from "vitest"

import { upsertEnvVars } from "./env.js"
import {
  buildOtelResourceAttributes,
  buildOtlpJsonLog,
  buildOtlpJsonMetric,
  buildOtlpJsonTrace,
  encodeOtlpHeaders,
  grafanaOtlpBaseUrl,
  grafanaOtlpHeaders,
  injectOtelModule,
  newRelicDashboardUrl,
  newRelicNerdGraphUrl,
  newRelicOtlpEndpoint,
  newRelicOtlpHeaders,
  OTEL_PACKAGES,
  otlpLogsUrl,
  otlpMetricsUrl,
  otlpTracesUrl,
  parseOtlpHeaders,
  postOtlpJsonSignals,
  sanitizeGrafanaResourceName,
  syncSharedOtlpEnv,
} from "./otel.js"

describe("OpenTelemetry helpers", () => {
  it("installs exporters for traces, logs, and metrics", () => {
    const names = OTEL_PACKAGES.map((name) => name.replace(/(?<=.)@.*$/, ""))
    expect(names).toContain("@opentelemetry/exporter-logs-otlp-http")
    expect(names).toContain("@opentelemetry/exporter-metrics-otlp-http")
    expect(names).toContain("@opentelemetry/sdk-metrics")
    expect(names).toContain("@opentelemetry/resources")
  })
  it("encodes and parses OTLP header bags", () => {
    const encoded = encodeOtlpHeaders({ Authorization: "Basic abc=" })
    expect(encoded).toBe("Authorization=Basic%20abc%3D")
    expect(parseOtlpHeaders(encoded)).toEqual({ Authorization: "Basic abc=" })
  })

  it("resolves Grafana and New Relic OTLP URLs", () => {
    expect(grafanaOtlpBaseUrl("https://otlp-gateway.example.net")).toBe(
      "https://otlp-gateway.example.net/otlp",
    )
    expect(grafanaOtlpBaseUrl("https://otlp-gateway.example.net/otlp")).toBe(
      "https://otlp-gateway.example.net/otlp",
    )
    expect(otlpTracesUrl("https://otlp.nr-data.net")).toBe(
      "https://otlp.nr-data.net/v1/traces",
    )
    expect(otlpTracesUrl("https://otlp.nr-data.net/v1/traces")).toBe(
      "https://otlp.nr-data.net/v1/traces",
    )
    expect(otlpLogsUrl("https://otlp.nr-data.net")).toBe(
      "https://otlp.nr-data.net/v1/logs",
    )
    expect(otlpLogsUrl("https://otlp.nr-data.net/v1/logs")).toBe(
      "https://otlp.nr-data.net/v1/logs",
    )
    expect(otlpMetricsUrl("https://otlp.nr-data.net/v1/metrics")).toBe(
      "https://otlp.nr-data.net/v1/metrics",
    )
    expect(newRelicNerdGraphUrl("eu")).toBe("https://api.eu.newrelic.com/graphql")
    expect(newRelicNerdGraphUrl("us")).toBe("https://api.newrelic.com/graphql")
    expect(newRelicOtlpEndpoint("eu")).toBe("https://otlp.eu01.nr-data.net")
    expect(newRelicOtlpEndpoint("jp")).toBe("https://otlp.jp.nr-data.net")
    expect(newRelicDashboardUrl("us", 42)).toContain("account=42")
    expect(newRelicDashboardUrl("eu", 42)).toContain("one.eu.newrelic.com")
  })

  it("builds vendor OTLP headers", () => {
    expect(parseOtlpHeaders(grafanaOtlpHeaders("123", "glc_x")).Authorization).toMatch(/^Basic /)
    expect(parseOtlpHeaders(newRelicOtlpHeaders("NRAL_x"))["api-key"]).toBe("NRAL_x")
    expect(sanitizeGrafanaResourceName("My App!")).toBe("my-app")
    expect(sanitizeGrafanaResourceName("***")).toBe("app")
  })

  it("builds resource attributes and OTLP JSON payloads for every signal", () => {
    expect(buildOtelResourceAttributes({
      serviceNamespace: "web",
      deploymentEnvironment: "production",
    })).toContain("service.namespace=web")
    expect(buildOtelResourceAttributes({
      serviceNamespace: "web",
      deploymentEnvironment: "production",
    })).toContain("telemetry.sdk.language=nodejs")
    expect(buildOtlpJsonTrace("span", "web", "proof")).toContain("\"kind\":2")
    expect(buildOtlpJsonLog("hello", "web", "proof")).toContain("resourceLogs")
    expect(buildOtlpJsonMetric("web", "proof")).toContain("http.server.request.duration")
  })

  it("does not copy a generic OTEL endpoint when both backends are configured", () => {
    const dir = mkdtempSync(join(tmpdir(), "otel-dual-"))
    upsertEnvVars(dir, {
      GRAFANA_OTLP_ENDPOINT: "https://grafana.example/otlp",
      GRAFANA_OTLP_HEADERS: "Authorization=Basic%20abc",
      NEW_RELIC_OTLP_ENDPOINT: "https://otlp.nr-data.net",
      NEW_RELIC_OTLP_HEADERS: "api-key=NRAL",
    })
    syncSharedOtlpEnv(dir, "web")
    const envFile = readFileSync(join(dir, ".env.local"), "utf8")
    expect(envFile).toContain("OTEL_SERVICE_NAME=web")
    expect(envFile).not.toContain("OTEL_EXPORTER_OTLP_ENDPOINT=https://grafana.example/otlp")
  })

  it("writes lib/otel.ts and copies a single backend onto OTEL_* env vars", () => {
    const dir = mkdtempSync(join(tmpdir(), "otel-inject-"))
    mkdirSync(join(dir, "app"), { recursive: true })
    upsertEnvVars(dir, {
      GRAFANA_OTLP_ENDPOINT: "https://otlp-gateway.example.net/otlp",
      GRAFANA_OTLP_HEADERS: "Authorization=Basic%20abc",
    })
    injectOtelModule(dir)
    syncSharedOtlpEnv(dir, "web", "deployment.environment=test")
    expect(readFileSync(join(dir, "lib/otel.ts"), "utf8")).toContain("registerOTel")
    expect(readFileSync(join(dir, "lib/otel.ts"), "utf8")).toContain("OTLPLogExporter")
    expect(readFileSync(join(dir, "lib/otel.ts"), "utf8")).toContain("OTLPMetricExporter")
    expect(readFileSync(join(dir, "lib/otel.ts"), "utf8")).toContain("captureConsoleLogs")
    const envFile = readFileSync(join(dir, ".env.local"), "utf8")
    expect(envFile).toContain("OTEL_SERVICE_NAME=web")
    expect(envFile).toContain("OTEL_EXPORTER_OTLP_ENDPOINT=https://otlp-gateway.example.net/otlp")
    expect(envFile).toContain("OTEL_LOGS_ENABLED=true")
    expect(envFile).toContain("OTEL_METRICS_ENABLED=true")
  })

  it("posts traces, logs, and metrics and reports the first failing signal", async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input)
      const status = url.includes("/v1/logs") ? 401 : 200
      return {
        ok: status >= 200 && status < 300,
        status,
        text: async () => status === 200 ? "" : "unauthorized",
      } as Response
    }) as unknown as typeof fetch
    try {
      const ok = await postOtlpJsonSignals({
        endpoint: "https://otlp.example/otlp",
        headers: "Authorization=Basic%20abc",
        name: "proof",
        serviceName: "web",
        proof: "test",
      })
      expect(ok.success).toBe(false)
      expect(ok.details).toContain("logs")
      const urls = vi.mocked(globalThis.fetch).mock.calls.map((call) => String(call[0]))
      expect(urls.some((url) => url.includes("/v1/traces"))).toBe(true)
      expect(urls.some((url) => url.includes("/v1/logs"))).toBe(true)

      globalThis.fetch = vi.fn(async () => ({
        ok: true,
        status: 200,
        text: async () => "",
      } as Response)) as unknown as typeof fetch
      const all = await postOtlpJsonSignals({
        endpoint: "https://otlp.example/otlp",
        headers: "Authorization=Basic%20abc",
        name: "proof",
        serviceName: "web",
        proof: "test",
      })
      expect(all.success).toBe(true)
      expect(all.details).toContain("metrics")

      globalThis.fetch = vi.fn(async (input) => {
        const url = String(input)
        const status = url.includes("/v1/metrics") ? 503 : 200
        return {
          ok: status >= 200 && status < 300,
          status,
          text: async () => status === 200 ? "" : "unavailable",
        } as Response
      }) as unknown as typeof fetch
      const metricsFail = await postOtlpJsonSignals({
        endpoint: "https://otlp.example/otlp",
        headers: "Authorization=Basic%20abc",
        name: "proof",
        serviceName: "web",
        proof: "test",
        logs: false,
      })
      expect(metricsFail.success).toBe(false)
      expect(metricsFail.details).toContain("metrics")
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
