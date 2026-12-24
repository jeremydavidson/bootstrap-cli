import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { VercelAdapter } from "../src/adapters/vercel.adapter.js"
import { parseBootstrapConfig } from "../src/config/schema.js"

function createNextApp(layout: string): string {
  const dir = mkdtempSync(join(tmpdir(), "vercel-adapter-"))
  mkdirSync(join(dir, "app"))
  writeFileSync(join(dir, "app", "layout.tsx"), layout)
  return dir
}

describe("VercelAdapter", () => {
  it("is credentialless and provisions both features by default", async () => {
    const adapter = new VercelAdapter()

    expect(adapter.requiresMasterToken).toBe(false)
    expect(adapter.packages).toEqual(["@vercel/analytics", "@vercel/speed-insights"])
    await expect(adapter.provision({
      enabled: true,
      analytics: true,
      speedInsights: true,
    }, "")).resolves.toEqual({
      analytics: true,
      speedInsights: true,
    })
  })

  it("injects both components into the body and remains idempotent", async () => {
    const dir = createNextApp(`export default function RootLayout({ children }) {
  return <html><body>{children}</body></html>
}
`)
    const adapter = new VercelAdapter()
    const config = { enabled: true, analytics: true, speedInsights: true }

    await adapter.injectCode(dir, await adapter.provision(config, ""), config)
    await adapter.injectCode(dir, await adapter.provision(config, ""), config)

    const source = readFileSync(join(dir, "app", "layout.tsx"), "utf8")
    expect(source).toContain("from \"@vercel/analytics/react\"")
    expect(source).toContain("from \"@vercel/speed-insights/next\"")
    expect(source.match(/<Analytics \/>/g)).toHaveLength(1)
    expect(source.match(/<SpeedInsights \/>/g)).toHaveLength(1)
  })

  it("respects feature switches", async () => {
    const dir = createNextApp(`export default function RootLayout({ children }) {
  return <html><body>{children}</body></html>
}
`)
    const adapter = new VercelAdapter()
    const config = { enabled: true, analytics: false, speedInsights: true }

    await adapter.injectCode(dir, await adapter.provision(config, ""), config)

    const source = readFileSync(join(dir, "app", "layout.tsx"), "utf8")
    expect(source).not.toContain("@vercel/analytics/react")
    expect(source).toContain("from \"@vercel/speed-insights/next\"")
    expect(source).not.toContain("<Analytics />")
    expect(source).toContain("<SpeedInsights />")
  })

  it("accepts the service in the bootstrap schema without a token", () => {
    const config = parseBootstrapConfig({
      targetDir: ".",
      services: { vercel: {} },
    })

    expect(config.services.vercel).toEqual({
      enabled: true,
      analytics: true,
      speedInsights: true,
    })
  })
})
