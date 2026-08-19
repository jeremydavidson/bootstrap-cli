import { mkdirSync, mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { upsertEnvVars } from "./env.js"
import {
  encodeOtlpHeaders,
  grafanaOtlpBaseUrl,
  grafanaOtlpHeaders,
  injectOtelModule,
  newRelicDashboardUrl,
  newRelicNerdGraphUrl,
  newRelicOtlpEndpoint,
  newRelicOtlpHeaders,
  otlpTracesUrl,
  parseOtlpHeaders,
  sanitizeGrafanaResourceName,
  syncSharedOtlpEnv,
} from "./otel.js"

describe("OpenTelemetry helpers", () => {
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
    const envFile = readFileSync(join(dir, ".env.local"), "utf8")
    expect(envFile).toContain("OTEL_SERVICE_NAME=web")
    expect(envFile).toContain("OTEL_EXPORTER_OTLP_ENDPOINT=https://otlp-gateway.example.net/otlp")
  })
})
