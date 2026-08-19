import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@clack/prompts", () => ({
  select: vi.fn(),
  text: vi.fn(),
}))

import * as prompts from "@clack/prompts"

import { GrafanaAdapter } from "../src/adapters/grafana.adapter.js"
import { NewRelicAdapter } from "../src/adapters/newrelic.adapter.js"

describe("OpenTelemetry adapter prompts", () => {
  beforeEach(() => {
    vi.mocked(prompts.select).mockReset()
    vi.mocked(prompts.text).mockReset()
  })

  it("collects Grafana Cloud stack options", async () => {
    vi.mocked(prompts.select).mockResolvedValue("existing")
    vi.mocked(prompts.text)
      .mockResolvedValueOnce("acme")
      .mockResolvedValueOnce("web")
      .mockResolvedValueOnce("next-app")
      .mockResolvedValueOnce("us")

    const config = await new GrafanaAdapter().promptOptions()
    expect(config).toEqual({
      enabled: true,
      mode: "existing",
      orgSlug: "acme",
      stackSlug: "web",
      serviceName: "next-app",
      region: "us",
    })
  })

  it("defaults Grafana service name and region when left blank", async () => {
    vi.mocked(prompts.select).mockResolvedValue("create")
    vi.mocked(prompts.text)
      .mockResolvedValueOnce("acme")
      .mockResolvedValueOnce("web")
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce("")

    const config = await new GrafanaAdapter().promptOptions()
    expect(config.mode).toBe("create")
    expect(config.serviceName).toBe("next-app")
    expect(config.region).toBe("us")
  })

  it("collects New Relic account and region options", async () => {
    vi.mocked(prompts.select)
      .mockResolvedValueOnce("existing")
      .mockResolvedValueOnce("eu")
    vi.mocked(prompts.text)
      .mockResolvedValueOnce("123456")
      .mockResolvedValueOnce("web")

    const config = await new NewRelicAdapter().promptOptions()
    expect(config).toEqual({
      enabled: true,
      mode: "existing",
      accountId: 123456,
      region: "eu",
      serviceName: "web",
    })
  })

  it("defaults New Relic service name and maps unknown region to us", async () => {
    vi.mocked(prompts.select)
      .mockResolvedValueOnce("create")
      .mockResolvedValueOnce("us")
    vi.mocked(prompts.text)
      .mockResolvedValueOnce("99")
      .mockResolvedValueOnce("")

    const config = await new NewRelicAdapter().promptOptions()
    expect(config.mode).toBe("create")
    expect(config.region).toBe("us")
    expect(config.serviceName).toBe("next-app")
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
})
