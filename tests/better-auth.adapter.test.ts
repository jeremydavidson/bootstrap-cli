import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { BetterAuthAdapter } from "../src/adapters/better-auth.adapter.js"

const config = {
  enabled: true,
  databaseUrl: "postgresql://user@example.com/app",
  appName: "Example App",
}

describe("BetterAuthAdapter", () => {
  it("generates a runtime secret and injects auth configuration", async () => {
    const adapter = new BetterAuthAdapter()
    const secrets = await adapter.provision(config, "")
    const dir = mkdtempSync(join(tmpdir(), "bootstrap-better-auth-"))
    await adapter.injectCode(dir, secrets, config)

    expect(secrets.secret.length).toBeGreaterThan(30)
    expect(readFileSync(join(dir, ".env.local"), "utf8"))
      .toContain("BETTER_AUTH_SECRET=")
    expect(readFileSync(join(dir, "lib/auth.ts"), "utf8"))
      .toContain("betterAuth")
  })

  it("validates supported database URLs", async () => {
    const result = await new BetterAuthAdapter().validate({
      databaseUrl: config.databaseUrl,
      secret: "replace-me",
    }, config)

    expect(result.success).toBe(true)
  })

  it("rejects unsupported database URLs", async () => {
    const result = await new BetterAuthAdapter().validate({
      databaseUrl: "redis://example.com/app",
      secret: "replace-me",
    }, config)

    expect(result.success).toBe(false)
  })

  it("reports invalid database URLs and builds walkthrough data", async () => {
    const adapter = new BetterAuthAdapter()
    const result = await adapter.validate({
      databaseUrl: "not-a-url",
      secret: "replace-me",
    }, config)
    const walkthrough = await adapter.getWalkthroughData({
      databaseUrl: config.databaseUrl,
      secret: "replace-me",
      baseUrl: "https://example.com",
    }, config)

    expect(result.success).toBe(false)
    expect(walkthrough.dashboardUrl).toBe("https://example.com")
  })
})
