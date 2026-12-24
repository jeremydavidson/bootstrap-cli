import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { datadogAdapter } from "../src/adapters/datadog.adapter.js"

const config = {
  enabled: true,
  site: "datadoghq.com" as const,
  serviceName: "web",
  deploymentEnvironment: "development" as const,
  exportLogs: true,
  exportMetrics: true,
  captureConsoleLogs: true,
}

describe("DatadogAdapter", () => {
  it("provisions Datadog OTLP headers", async () => {
    const secrets = await datadogAdapter.provision(config, "api-key-placeholder")

    expect(secrets.endpoint).toBe("https://otlp.datadoghq.com")
    expect(secrets.headers).toContain("DD-API-KEY")
  })

  it("rejects an empty Datadog API key", async () => {
    await expect(datadogAdapter.provision(config, " "))
      .rejects.toThrow("API key is empty")
  })

  it("builds walkthrough data", async () => {
    const secrets = await datadogAdapter.provision(config, "api-key-placeholder")
    const walkthrough = await datadogAdapter.getWalkthroughData(secrets, config)

    expect(walkthrough.resourceName).toBe("web")
    expect(walkthrough.dashboardUrl).toContain("datadoghq.com")
  })

  it("injects the shared OpenTelemetry module", async () => {
    const secrets = await datadogAdapter.provision(config, "api-key-placeholder")
    const dir = mkdtempSync(join(tmpdir(), "bootstrap-datadog-"))

    await datadogAdapter.injectCode(dir, secrets, config)

    expect(readFileSync(join(dir, ".env.local"), "utf8"))
      .toContain("DATADOG_OTLP_ENDPOINT=https://otlp.datadoghq.com")
    expect(readFileSync(join(dir, "lib/otel.ts"), "utf8"))
      .toContain("registerOTelFromEnv")
  })
})
