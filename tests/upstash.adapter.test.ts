import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import { UpstashAdapter } from "../src/adapters/upstash.adapter.js"

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
  vi.restoreAllMocks()
})

const config = {
  enabled: true,
  restUrl: "https://example.upstash.io/",
}

describe("UpstashAdapter", () => {
  it("normalizes the REST URL and injects the Redis helper", async () => {
    const adapter = new UpstashAdapter()
    const secrets = await adapter.provision(config, "token-placeholder")
    const dir = mkdtempSync(join(tmpdir(), "bootstrap-upstash-"))
    await adapter.injectCode(dir, secrets, config)

    expect(secrets.restUrl).toBe("https://example.upstash.io")
    expect(readFileSync(join(dir, "lib/upstash.ts"), "utf8"))
      .toContain("Redis.fromEnv")
  })

  it("proves connectivity with PING", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('"PONG"', { status: 200 }))
    globalThis.fetch = fetchMock as typeof fetch

    const result = await new UpstashAdapter().validate({
      ...config,
      restUrl: "https://example.upstash.io",
      restToken: "token-placeholder",
    }, config)

    expect(result.success).toBe(true)
    expect(result.details).toContain("PING")
    expect(fetchMock).toHaveBeenCalledWith(
      "https://example.upstash.io/ping",
      { headers: { Authorization: "Bearer token-placeholder" } },
    )
  })

  it("reports failed PING responses", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response("ERR", { status: 500 }))
    const result = await new UpstashAdapter().validate({
      ...config,
      restUrl: "https://example.upstash.io",
      restToken: "token-placeholder",
    }, config)
    expect(result.success).toBe(false)
    expect(result.details).toContain("ERR")
  })

  it("rejects an empty REST token", async () => {
    await expect(new UpstashAdapter().provision({
      ...config,
    }, "")).rejects.toThrow("token is empty")
  })
})
