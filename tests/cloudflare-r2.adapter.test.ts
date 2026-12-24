import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import {
  CloudflareR2Adapter,
  CloudflareR2AdapterConfigSchema,
} from "../src/adapters/cloudflare-r2.adapter.js"

const adapter = new CloudflareR2Adapter()

afterEach(() => {
  vi.restoreAllMocks()
})

const config = {
  enabled: true,
  accountId: "0123456789abcdef0123456789abcdef",
  bucketName: "bootstrap-assets",
  storageClass: "Standard" as const,
  jurisdiction: "default" as const,
}

describe("Cloudflare R2 adapter", () => {
  it("validates bucket configuration", () => {
    expect(CloudflareR2AdapterConfigSchema.parse(config).bucketName)
      .toBe("bootstrap-assets")
    expect(() => CloudflareR2AdapterConfigSchema.parse({
      ...config,
      bucketName: "Not valid",
    })).toThrow()
  })

  it("creates a bucket with the Cloudflare API token and injects server helpers", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true, errors: [], result: null }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }))
      .mockResolvedValueOnce(new Response("ok", { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
    vi.stubGlobal("fetch", fetchMock)

    const secrets = await adapter.provision(config, "cf-r2-token")
    const targetDir = mkdtempSync(join(tmpdir(), "bootstrap-r2-"))
    await adapter.injectCode(targetDir, secrets, config)
    const result = await adapter.validate(secrets, config)

    expect(result.success).toBe(true)
    expect(fetchMock.mock.calls[0]?.[0]).toContain("/r2/buckets")
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
      headers: { Authorization: "Bearer cf-r2-token" },
    })
    const env = readFileSync(join(targetDir, ".env.local"), "utf8")
    expect(env).toContain("CLOUDFLARE_ACCOUNT_ID=0123456789abcdef0123456789abcdef")
    expect(env).toContain("CLOUDFLARE_R2_BUCKET=bootstrap-assets")
    expect(env).toContain("CLOUDFLARE_API_TOKEN=cf-r2-token")
    expect(readFileSync(join(targetDir, "lib/cloudflare-r2.ts"), "utf8"))
      .toContain("putR2Object")
  })

  it("reuses an existing bucket after a conflict", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response("already exists", { status: 409 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true, errors: [], result: {} }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }))
    vi.stubGlobal("fetch", fetchMock)

    await expect(adapter.provision(config, "cf-r2-token")).resolves.toMatchObject({
      bucketName: "bootstrap-assets",
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[1]?.[0]).toContain("/r2/buckets/bootstrap-assets")
  })

  it("reports Cloudflare API errors and exposes walkthrough data", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      success: false,
      errors: [{ message: "missing R2 permission" }],
      result: null,
    }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })))

    await expect(adapter.provision(config, "cf-r2-token"))
      .rejects.toThrow("missing R2 permission")

    const data = await adapter.getWalkthroughData({
      accountId: config.accountId,
      bucketName: config.bucketName,
      apiToken: "cf-r2-token",
      endpoint: "https://api.cloudflare.com/client/v4",
      jurisdiction: "default",
    }, config)
    expect(data.dashboardUrl).toContain("/r2/overview")
    expect(data.liveStatus.proof).toContain("PUT")
  })

  it("returns a failed validation when object upload is rejected", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("forbidden", { status: 403 })))
    const result = await adapter.validate({
      accountId: config.accountId,
      bucketName: config.bucketName,
      apiToken: "cf-r2-token",
      endpoint: "https://api.cloudflare.com/client/v4",
      jurisdiction: "default",
    }, config)
    expect(result).toEqual({
      success: false,
      details: "R2 validation upload HTTP 403",
    })
  })
})
