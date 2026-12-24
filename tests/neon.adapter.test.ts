import { existsSync, mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("@neondatabase/serverless", () => ({
  neon: vi.fn(),
}))

import { neon } from "@neondatabase/serverless"

import { NeonAdapter } from "../src/adapters/neon.adapter.js"

const originalNeon = vi.mocked(neon)

afterEach(() => {
  originalNeon.mockReset()
  vi.restoreAllMocks()
})

describe("NeonAdapter", () => {
  it("uses a configured connection and injects database helpers", async () => {
    const adapter = new NeonAdapter()
    const config = {
      enabled: true,
      databaseName: "web",
      connectionString: "postgresql://user@example.com/web?sslmode=require",
    }
    const secrets = await adapter.provision(config, "")
    const dir = mkdtempSync(join(tmpdir(), "bootstrap-neon-"))

    await adapter.injectCode(dir, secrets, config)

    expect(readFileSync(join(dir, ".env.local"), "utf8"))
      .toContain("DATABASE_URL=postgresql://user@example.com/web?sslmode=require")
    expect(existsSync(join(dir, "lib/neon.ts"))).toBe(true)
  })

  it("falls back to the master token as a connection string", async () => {
    const secrets = await new NeonAdapter().provision({
      enabled: true,
      databaseName: "neondb",
    }, "postgresql://user@example.com/neondb?sslmode=require")

    expect(secrets.connectionString).toContain("postgresql://")
  })

  it("proves database connectivity with SELECT 1", async () => {
    const query = vi.fn().mockResolvedValue([{ connected: 1 }])
    originalNeon.mockReturnValue(query as unknown as ReturnType<typeof neon>)

    const result = await new NeonAdapter().validate({
      connectionString: "postgresql://user@example.com/neondb",
      databaseName: "neondb",
    }, {
      enabled: true,
      databaseName: "neondb",
    })

    expect(result.success).toBe(true)
    expect(result.details).toContain("SELECT 1")
    expect(query).toHaveBeenCalled()
    expect(query.mock.calls[0]?.[0]?.[0]).toBe("SELECT 1 AS connected")
  })

  it("reports failed database connectivity", async () => {
    const rejectedQuery = vi.fn().mockRejectedValue(new Error("database unavailable"))
    originalNeon.mockReturnValue(
      rejectedQuery as unknown as ReturnType<typeof neon>,
    )

    const result = await new NeonAdapter().validate({
      connectionString: "postgresql://user@example.com/neondb",
      databaseName: "neondb",
    }, {
      enabled: true,
      databaseName: "neondb",
    })

    expect(result.success).toBe(false)
    expect(result.details).toContain("database unavailable")
  })

  it("reports the Neon host in walkthrough data", async () => {
    const walkthrough = await new NeonAdapter().getWalkthroughData({
      connectionString: "postgresql://user@ep-example.us-east-2.aws.neon.tech/neondb",
      databaseName: "neondb",
    }, {
      enabled: true,
      databaseName: "neondb",
    })

    expect(walkthrough.liveStatus.host)
      .toBe("ep-example.us-east-2.aws.neon.tech")
  })

  it("rejects invalid connection strings", async () => {
    await expect(new NeonAdapter().provision({
      enabled: true,
      databaseName: "neondb",
    }, "replace-me")).rejects.toThrow("invalid")
  })
})
