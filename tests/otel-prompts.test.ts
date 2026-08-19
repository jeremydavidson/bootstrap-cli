import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@clack/prompts", () => ({
  confirm: vi.fn(),
  select: vi.fn(),
  text: vi.fn(),
}))

import * as prompts from "@clack/prompts"

import { GrafanaAdapter } from "../src/adapters/grafana.adapter.js"
import { NewRelicAdapter } from "../src/adapters/newrelic.adapter.js"
import { promptOtelSignals } from "../src/engine/otel.js"

function mockOtelSignalPrompts(options?: {
  serviceName?: string
  serviceNamespace?: string
  environment?: string
  logs?: boolean
  metrics?: boolean
  captureConsole?: boolean
}): void {
  vi.mocked(prompts.text)
    .mockResolvedValueOnce(options?.serviceName ?? "next-app")
    .mockResolvedValueOnce(options?.serviceNamespace ?? "web")
  vi.mocked(prompts.select).mockResolvedValueOnce(options?.environment ?? "development")
  vi.mocked(prompts.confirm)
    .mockResolvedValueOnce(options?.logs ?? true)
    .mockResolvedValueOnce(options?.metrics ?? true)
  if ((options?.logs ?? true) === true) {
    vi.mocked(prompts.confirm).mockResolvedValueOnce(options?.captureConsole ?? true)
  }
}

describe("OpenTelemetry adapter prompts", () => {
  beforeEach(() => {
    vi.mocked(prompts.select).mockReset()
    vi.mocked(prompts.text).mockReset()
    vi.mocked(prompts.confirm).mockReset()
  })

  it("collects Grafana Cloud stack options plus OTel signals", async () => {
    vi.mocked(prompts.select).mockResolvedValueOnce("existing")
    vi.mocked(prompts.text)
      .mockResolvedValueOnce("acme")
      .mockResolvedValueOnce("web")
      .mockResolvedValueOnce("us")
    mockOtelSignalPrompts({ serviceName: "next-app", serviceNamespace: "web" })

    const config = await new GrafanaAdapter().promptOptions()
    expect(config).toEqual({
      enabled: true,
      mode: "existing",
      orgSlug: "acme",
      stackSlug: "web",
      region: "us",
      serviceName: "next-app",
      serviceNamespace: "web",
      deploymentEnvironment: "development",
      exportLogs: true,
      exportMetrics: true,
      captureConsoleLogs: true,
    })
  })

  it("defaults Grafana service name, namespace, and region when left blank", async () => {
    vi.mocked(prompts.select).mockResolvedValueOnce("create")
    vi.mocked(prompts.text)
      .mockResolvedValueOnce("acme")
      .mockResolvedValueOnce("web")
      .mockResolvedValueOnce("")
    mockOtelSignalPrompts({ serviceName: "", serviceNamespace: "" })

    const config = await new GrafanaAdapter().promptOptions()
    expect(config.mode).toBe("create")
    expect(config.serviceName).toBe("next-app")
    expect(config.serviceNamespace).toBe("next-app")
    expect(config.region).toBe("us")
  })

  it("collects New Relic account and region options plus OTel signals", async () => {
    vi.mocked(prompts.select)
      .mockResolvedValueOnce("existing")
      .mockResolvedValueOnce("eu")
    vi.mocked(prompts.text).mockResolvedValueOnce("123456")
    mockOtelSignalPrompts({
      serviceName: "web",
      serviceNamespace: "default",
      environment: "production",
    })

    const config = await new NewRelicAdapter().promptOptions()
    expect(config).toEqual({
      enabled: true,
      mode: "existing",
      accountId: 123456,
      region: "eu",
      serviceName: "web",
      serviceNamespace: "default",
      deploymentEnvironment: "production",
      exportLogs: true,
      exportMetrics: true,
      captureConsoleLogs: true,
    })
  })

  it("defaults New Relic service name and maps unknown region to us", async () => {
    vi.mocked(prompts.select)
      .mockResolvedValueOnce("create")
      .mockResolvedValueOnce("us")
    vi.mocked(prompts.text).mockResolvedValueOnce("99")
    mockOtelSignalPrompts({ serviceName: "", serviceNamespace: "" })

    const config = await new NewRelicAdapter().promptOptions()
    expect(config.mode).toBe("create")
    expect(config.region).toBe("us")
    expect(config.serviceName).toBe("next-app")
  })

  it("skips console capture when OTLP logs are disabled", async () => {
    const result = await (async () => {
      vi.mocked(prompts.text)
        .mockResolvedValueOnce("api")
        .mockResolvedValueOnce("payments")
      vi.mocked(prompts.select).mockResolvedValueOnce("preview")
      vi.mocked(prompts.confirm)
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(true)
      return promptOtelSignals({ serviceName: "api", serviceNamespace: "payments" })
    })()
    expect(result.exportLogs).toBe(false)
    expect(result.captureConsoleLogs).toBe(false)
    expect(result.deploymentEnvironment).toBe("preview")
    expect(prompts.confirm).toHaveBeenCalledTimes(2)
  })

  it("throws when Grafana setup is cancelled", async () => {
    vi.mocked(prompts.select).mockResolvedValue(Symbol.for("cancel"))
    await expect(new GrafanaAdapter().promptOptions()).rejects.toThrow("Cancelled")

    vi.mocked(prompts.select).mockResolvedValue("existing")
    vi.mocked(prompts.text).mockResolvedValueOnce(Symbol.for("cancel"))
    await expect(new GrafanaAdapter().promptOptions()).rejects.toThrow("Cancelled")

    vi.mocked(prompts.select).mockResolvedValue("existing")
    vi.mocked(prompts.text)
      .mockResolvedValueOnce("acme")
      .mockResolvedValueOnce(Symbol.for("cancel"))
    await expect(new GrafanaAdapter().promptOptions()).rejects.toThrow("Cancelled")
  })

  it("throws when New Relic setup is cancelled", async () => {
    vi.mocked(prompts.select).mockResolvedValueOnce(Symbol.for("cancel"))
    await expect(new NewRelicAdapter().promptOptions()).rejects.toThrow("Cancelled")

    vi.mocked(prompts.select).mockResolvedValueOnce("existing")
    vi.mocked(prompts.text).mockResolvedValueOnce(Symbol.for("cancel"))
    await expect(new NewRelicAdapter().promptOptions()).rejects.toThrow("Cancelled")

    vi.mocked(prompts.select)
      .mockResolvedValueOnce("existing")
      .mockResolvedValueOnce(Symbol.for("cancel"))
    vi.mocked(prompts.text).mockResolvedValueOnce("123")
    await expect(new NewRelicAdapter().promptOptions()).rejects.toThrow("Cancelled")
  })

  it("throws when shared OTel signal prompts are cancelled", async () => {
    vi.mocked(prompts.text).mockResolvedValueOnce(Symbol.for("cancel"))
    await expect(promptOtelSignals({})).rejects.toThrow("Cancelled")

    vi.mocked(prompts.text)
      .mockResolvedValueOnce("web")
      .mockResolvedValueOnce(Symbol.for("cancel"))
    await expect(promptOtelSignals({})).rejects.toThrow("Cancelled")

    vi.mocked(prompts.text)
      .mockResolvedValueOnce("web")
      .mockResolvedValueOnce("ns")
    vi.mocked(prompts.select).mockResolvedValueOnce(Symbol.for("cancel"))
    await expect(promptOtelSignals({})).rejects.toThrow("Cancelled")
  })

  it("throws when OTel log or metric confirms are cancelled", async () => {
    vi.mocked(prompts.text)
      .mockResolvedValueOnce("web")
      .mockResolvedValueOnce("ns")
    vi.mocked(prompts.select).mockResolvedValueOnce("development")
    vi.mocked(prompts.confirm).mockResolvedValueOnce(Symbol.for("cancel"))
    await expect(promptOtelSignals({})).rejects.toThrow("Cancelled")

    vi.mocked(prompts.text)
      .mockResolvedValueOnce("web")
      .mockResolvedValueOnce("ns")
    vi.mocked(prompts.select).mockResolvedValueOnce("development")
    vi.mocked(prompts.confirm)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(Symbol.for("cancel"))
    await expect(promptOtelSignals({})).rejects.toThrow("Cancelled")

    vi.mocked(prompts.text)
      .mockResolvedValueOnce("web")
      .mockResolvedValueOnce("ns")
    vi.mocked(prompts.select).mockResolvedValueOnce("development")
    vi.mocked(prompts.confirm)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(Symbol.for("cancel"))
    await expect(promptOtelSignals({})).rejects.toThrow("Cancelled")
  })
})
