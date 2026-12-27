import { mkdtempSync,readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import { AlgoliaAdapter } from "../src/adapters/algolia.adapter.js"

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe("AlgoliaAdapter", () => {
  it("rejects an empty admin key", async () => {
    await expect(new AlgoliaAdapter().provision({
      enabled: true,
      applicationId: "app-placeholder",
      indexName: "products",
      searchOnlyApiKey: "search-key-placeholder",
    }, "")).rejects.toThrow("admin API key is empty")
  })

  it("provisions an existing index", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }))
    const secrets = await new AlgoliaAdapter().provision({
      enabled: true,
      applicationId: "app-placeholder",
      indexName: "products",
      searchOnlyApiKey: "search-key-placeholder",
    }, "admin-key-placeholder")

    expect(secrets.adminApiKey).toBe("admin-key-placeholder")
    expect(Object.keys(secrets)).not.toContain("adminApiKey")
    expect(globalThis.fetch).toHaveBeenCalledOnce()
  })

  it("injects public search credentials and a lite client", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bootstrap-algolia-"))
    await new AlgoliaAdapter().injectCode(dir, {
      applicationId: "app-placeholder",
      indexName: "products",
      searchOnlyApiKey: "search-key-placeholder",
      adminApiKey: "admin-key-placeholder",
    })

    expect(readFileSync(join(dir, ".env.local"), "utf8"))
      .toContain("NEXT_PUBLIC_ALGOLIA_APP_ID=app-placeholder")
    expect(readFileSync(join(dir, ".env.local"), "utf8"))
      .not.toContain("ALGOLIA_ADMIN_API_KEY")
    expect(readFileSync(join(dir, "lib/algolia.ts"), "utf8"))
      .toContain("liteClient")
  })

  it("reports validation failures and walkthrough data", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response("denied", { status: 403 }))
    const adapter = new AlgoliaAdapter()
    const result = await adapter.validate({
      applicationId: "app-placeholder",
      indexName: "products",
      searchOnlyApiKey: "search-key-placeholder",
      adminApiKey: "admin-key-placeholder",
    })
    const walkthrough = await adapter.getWalkthroughData({
      applicationId: "app-placeholder",
      indexName: "products",
      searchOnlyApiKey: "search-key-placeholder",
      adminApiKey: "admin-key-placeholder",
    })

    expect(result).toEqual({ success: false, details: "Algolia HTTP 403" })
    expect(walkthrough.resourceName).toBe("products")
  })
})
