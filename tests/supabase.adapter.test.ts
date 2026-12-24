import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import { SupabaseAdapter } from "../src/adapters/supabase.adapter.js"

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
  vi.restoreAllMocks()
})

const config = {
  enabled: true,
  projectRef: "project-placeholder",
  projectUrl: "https://project-placeholder.supabase.co",
  anonKey: "anon-placeholder",
}

describe("SupabaseAdapter", () => {
  it("provisions keys and injects the SSR server client", async () => {
    const adapter = new SupabaseAdapter()
    const secrets = await adapter.provision(config, "service-role-placeholder")
    const dir = mkdtempSync(join(tmpdir(), "bootstrap-supabase-"))

    await adapter.injectCode(dir, secrets, config)

    expect(readFileSync(join(dir, ".env.local"), "utf8"))
      .toContain("SUPABASE_SERVICE_ROLE_KEY=service-role-placeholder")
    expect(readFileSync(join(dir, "lib/supabase/server.ts"), "utf8"))
      .toContain("createServerClient")
    expect(readFileSync(join(dir, "lib/supabase/middleware.ts"), "utf8"))
      .toContain("updateSupabaseSession")
    expect(readFileSync(join(dir, "middleware.ts"), "utf8"))
      .toContain("export async function middleware")
  })

  it("validates the Supabase auth endpoint", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValue(new Response("{}", { status: 200 }))
    globalThis.fetch = fetchMock as typeof fetch

    const result = await new SupabaseAdapter().validate({
      ...config,
      serviceRoleKey: "service-role-placeholder",
    }, config)

    expect(result.success).toBe(true)
    expect(fetchMock).toHaveBeenCalledWith(
      "https://project-placeholder.supabase.co/auth/v1/settings",
      {
        headers: {
          apikey: "anon-placeholder",
          Authorization: "Bearer anon-placeholder",
        },
      },
    )
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it("reports Supabase validation failures", async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValue(new Response("forbidden", { status: 401 }))

    const result = await new SupabaseAdapter().validate({
      ...config,
      serviceRoleKey: "service-role-placeholder",
    }, config)

    expect(result.success).toBe(false)
    expect(result.details).toContain("401")
  })

  it("reports request failures and builds walkthrough data", async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new Error("network unavailable"))
    const adapter = new SupabaseAdapter()
    const result = await adapter.validate({
      ...config,
      serviceRoleKey: "service-role-placeholder",
    }, config)
    const walkthrough = await adapter.getWalkthroughData({
      ...config,
      serviceRoleKey: "service-role-placeholder",
    }, config)

    expect(result.success).toBe(false)
    expect(result.details).toContain("network unavailable")
    expect(walkthrough.dashboardUrl).toContain("project-placeholder")
  })

  it("refuses to overwrite an existing middleware entrypoint", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bootstrap-supabase-existing-"))
    writeFileSync(join(dir, "middleware.ts"), "export default function middleware() {}\n")

    await expect(new SupabaseAdapter().injectCode(
      dir,
      { ...config, serviceRoleKey: "service-role-placeholder" },
      config,
    )).rejects.toThrow("middleware.ts already exists")
  })

  it("writes helpers beside a src app", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bootstrap-supabase-src-"))
    mkdirSync(join(dir, "src/app"), { recursive: true })

    await new SupabaseAdapter().injectCode(
      dir,
      { ...config, serviceRoleKey: "service-role-placeholder" },
      config,
    )

    expect(readFileSync(join(dir, "src/middleware.ts"), "utf8"))
      .toContain("./lib/supabase/middleware")
    expect(readFileSync(join(dir, "src/lib/supabase/server.ts"), "utf8"))
      .toContain("createServerClient")
  })

  it("rejects an empty service role key", async () => {
    await expect(new SupabaseAdapter().provision(config, " "))
      .rejects.toThrow("service role key is empty")
  })
})
