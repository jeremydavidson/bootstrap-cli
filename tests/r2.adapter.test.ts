import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import { R2Adapter } from "../src/adapters/r2.adapter.js"

const originalFetch = globalThis.fetch
const config = { enabled: true, accountId: "account-placeholder", bucketName: "web-assets" }

afterEach(() => {
  globalThis.fetch = originalFetch
  vi.restoreAllMocks()
})

describe("R2Adapter", () => {
  it("reuses an existing bucket", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      result: [{ name: "web-assets" }],
    }), { status: 200 })) as typeof fetch

    const secrets = await new R2Adapter().provision(config, "token-placeholder")

    expect(secrets.endpoint).toContain("r2.cloudflarestorage.com")
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
  })

  it("creates a missing bucket", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ result: [] }), { status: 200 }))
      .mockResolvedValueOnce(new Response("{}", { status: 200 }))
    globalThis.fetch = fetchMock as typeof fetch

    await new R2Adapter().provision(config, "token-placeholder")

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({ method: "POST" })
  })

  it("validates R2 access", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }))
    const result = await new R2Adapter().validate({
      ...config,
      apiToken: "token-placeholder",
      endpoint: "https://example.r2.cloudflarestorage.com",
    }, config)

    expect(result.success).toBe(true)
  })

  it("injects R2 environment and walkthrough configuration", async () => {
    const adapter = new R2Adapter()
    const secrets = {
      ...config,
      apiToken: "token-placeholder",
      endpoint: "https://example.r2.cloudflarestorage.com",
    }
    const dir = mkdtempSync(join(tmpdir(), "bootstrap-r2-"))
    await adapter.injectCode(dir, secrets)
    const walkthrough = await adapter.getWalkthroughData(secrets)

    expect(readFileSync(join(dir, ".env.local"), "utf8"))
      .toContain("R2_BUCKET_NAME=web-assets")
    expect(walkthrough.resourceName).toBe("web-assets")
  })
})
