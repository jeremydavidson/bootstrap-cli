import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { VercelAnalyticsAdapter } from "../src/adapters/vercel-analytics.adapter.js"

describe("VercelAnalyticsAdapter", () => {
  it("rejects configurations with no enabled insight", async () => {
    await expect(new VercelAnalyticsAdapter().provision({
      enabled: true,
      analytics: false,
      speedInsights: false,
    }, "")).rejects.toThrow("Enable Vercel Analytics")
  })

  it("provisions both insight products without credentials", async () => {
    const secrets = await new VercelAnalyticsAdapter().provision({
      enabled: true,
      analytics: true,
      speedInsights: true,
    }, "")

    expect(secrets).toEqual({ analytics: true, speedInsights: true })
  })

  it("writes the selected insight components", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bootstrap-vercel-"))
    await new VercelAnalyticsAdapter().injectCode(dir, {
      analytics: true,
      speedInsights: false,
    })

    const source = readFileSync(join(dir, "components/vercel-insights.tsx"), "utf8")
    expect(source).toContain("@vercel/analytics/react")
    expect(source).not.toContain("@vercel/speed-insights/next")
    expect(source).toContain("<Analytics />")
  })

  it("validates and describes the configured products", async () => {
    const adapter = new VercelAnalyticsAdapter()
    const result = await adapter.validate({ analytics: true, speedInsights: false })
    const walkthrough = await adapter.getWalkthroughData({ analytics: true, speedInsights: false })

    expect(result).toEqual({
      success: true,
      details: "Vercel Analytics is configured",
    })
    expect(walkthrough.liveStatus).toEqual({ analytics: true, speedInsights: false })
  })
})
