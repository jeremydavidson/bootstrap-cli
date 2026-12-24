import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("@clack/prompts", () => ({
  select: vi.fn(async () => "existing"),
  text: vi.fn(async () => "app-placeholder"),
}))

import { ClerkAdapter } from "../src/adapters/clerk.adapter.js"
import { parseBootstrapConfig } from "../src/config/schema.js"
import { buildAllTestHarnessSources } from "../src/engine/test-harness.js"

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
  vi.restoreAllMocks()
})

describe("Clerk config schema", () => {
  it("parses create options", () => {
    const config = parseBootstrapConfig({
      targetDir: ".",
      services: {
        clerk: {
          mode: "create",
          applicationName: "web",
        },
      },
      tokens: { clerk: "platform-placeholder" },
    })
    expect(config.services.clerk?.mode).toBe("create")
  })
})

describe("ClerkAdapter", () => {
  it("prompts for existing application options", async () => {
    const config = await new ClerkAdapter().promptOptions()

    expect(config.mode).toBe("existing")
    expect(config.applicationId).toBe("app-placeholder")
  })

  it("uses configured publishable key when the instance omits it", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      instance_id: "ins_configured",
      secret_key: "sk_configured",
    }), { status: 200 })) as typeof fetch

    const secrets = await new ClerkAdapter().provision({
      enabled: true,
      mode: "existing",
      applicationName: "web",
      publishableKey: "pk_configured",
    }, "sk_configured")

    expect(secrets.publishableKey).toBe("pk_configured")
  })

  it("creates an application and injects standard Next.js env vars", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response("[]", { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        application_id: "app_placeholder",
        name: "web",
        instances: [{
          instance_id: "ins_placeholder",
          environment_type: "development",
          publishable_key: "pk_placeholder",
          secret_key: "sk_placeholder",
        }],
      }), { status: 200 }))
    globalThis.fetch = fetchMock as typeof fetch

    const adapter = new ClerkAdapter()
    const config = {
      enabled: true,
      mode: "create" as const,
      applicationName: "web",
      domain: "example.com",
      template: "nextjs",
    }
    const secrets = await adapter.provision(config, "platform-placeholder")
    const dir = mkdtempSync(join(tmpdir(), "bootstrap-clerk-"))
    await adapter.injectCode(dir, secrets, config)

    expect(secrets.applicationId).toBe("app_placeholder")
    expect(fetchMock.mock.calls[0]?.[0])
      .toBe("https://api.clerk.com/v1/platform/applications?limit=100")
    expect(fetchMock.mock.calls[1]?.[0])
      .toBe("https://api.clerk.com/v1/platform/applications")
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({
      method: "POST",
    })
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)))
      .toEqual({
        name: "web",
        domain: "example.com",
        template: "nextjs",
        environment_types: ["development"],
      })
    expect(readFileSync(join(dir, ".env.local"), "utf8"))
      .toContain("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=pk_placeholder")
    expect(readFileSync(join(dir, ".env.local"), "utf8"))
      .toContain("CLERK_SECRET_KEY=sk_placeholder")
    expect(readFileSync(join(dir, "middleware.ts"), "utf8"))
      .toContain("clerkMiddleware")
  })

  it("falls back to an accountless claim after platform creation is rejected", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response("[]", { status: 200 }))
      .mockResolvedValueOnce(new Response("forbidden", { status: 403 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        publishable_key: "pk_claimed",
        secret_key: "sk_claimed",
        claim_url: "https://dashboard.clerk.com/apps/claim?token=claim-placeholder",
      }), { status: 200 }))
    globalThis.fetch = fetchMock as typeof fetch

    const secrets = await new ClerkAdapter().provision({
      enabled: true,
      mode: "create",
      applicationName: "web",
    }, "platform-placeholder")

    expect(secrets.publishableKey).toBe("pk_claimed")
    expect(secrets.claimUrl).toContain("dashboard.clerk.com")
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(String(fetchMock.mock.calls[2]?.[0])).toContain("accountless_applications")
  })

  it("creates an accountless application without a platform token", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      publishable_key: "pk_accountless",
      secret_key: "sk_accountless",
      claim_url: "https://dashboard.clerk.com/apps/claim?token=claim-placeholder",
    }), { status: 201 })) as typeof fetch

    const secrets = await new ClerkAdapter().provision({
      enabled: true,
      mode: "create",
      applicationName: "web",
    }, "")

    expect(secrets.publishableKey).toBe("pk_accountless")
    expect(secrets.claimUrl).toContain("claim-placeholder")
  })

  it("refuses to overwrite unrelated middleware", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bootstrap-clerk-middleware-"))
    writeFileSync(join(dir, "middleware.ts"), "export default function middleware() {}\n")

    await expect(new ClerkAdapter().injectCode(dir, {
      publishableKey: "pk_placeholder",
      secretKey: "sk_placeholder",
      apiToken: "sk_placeholder",
    }, {
      enabled: true,
      mode: "existing",
      applicationName: "web",
    })).rejects.toThrow("already exists")
  })

  it("reuses a named platform application", async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        data: [{ application_id: "app_existing", name: "web", instances: [] }],
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        application_id: "app_existing",
        name: "web",
        instances: [{
          instance_id: "ins_existing",
          environment_type: "development",
          publishable_key: "pk_existing",
          secret_key: "sk_existing",
        }],
      }), { status: 200 })) as typeof fetch

    const secrets = await new ClerkAdapter().provision({
      enabled: true,
      mode: "create",
      applicationName: "web",
    }, "platform-placeholder")

    expect(secrets.applicationId).toBe("app_existing")
    expect(secrets.instanceId).toBe("ins_existing")
  })

  it("creates after a missing application list endpoint", async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce(new Response("missing", { status: 404 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        application_id: "app_after_404",
        instances: [{
          environment_type: "development",
          publishable_key: "pk_after_404",
          secret_key: "sk_after_404",
        }],
      }), { status: 201 })) as typeof fetch

    const secrets = await new ClerkAdapter().provision({
      enabled: true,
      mode: "create",
      applicationName: "web",
    }, "platform-placeholder")

    expect(secrets.applicationId).toBe("app_after_404")
  })

  it("propagates non-not-found application lookup failures", async () => {
    globalThis.fetch = vi.fn().mockImplementation(async () =>
      new Response("upstream failure", { status: 500 }),
    ) as typeof fetch

    await expect(new ClerkAdapter().provision({
      enabled: true,
      mode: "create",
      applicationName: "web",
    }, "platform-placeholder")).rejects.toThrow("HTTP 500")
  })

  it("loads an existing instance directly when no application id is configured", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      instance_id: "ins_direct",
      publishable_key: "pk_direct",
      frontend_api_url: "https://example.clerk.accounts.dev",
    }), { status: 200 })) as typeof fetch

    const secrets = await new ClerkAdapter().provision({
      enabled: true,
      mode: "existing",
      applicationName: "web",
    }, "sk_direct")

    expect(secrets.instanceId).toBe("ins_direct")
    expect(secrets.secretKey).toBe("sk_direct")
  })

  it("loads an existing application by id and keeps Clerk middleware idempotent", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      application_id: "app_by_id",
      instances: [{
        instance_id: "ins_by_id",
        environment_type: "production",
        publishable_key: "pk_by_id",
        secret_key: "sk_by_id",
      }],
    }), { status: 200 })) as typeof fetch

    const adapter = new ClerkAdapter()
    const config = {
      enabled: true,
      mode: "existing" as const,
      applicationName: "web",
      applicationId: "app_by_id",
      instanceId: "ins_by_id",
    }
    const secrets = await adapter.provision(config, "platform-placeholder")
    const dir = mkdtempSync(join(tmpdir(), "bootstrap-clerk-proxy-"))
    writeFileSync(join(dir, "proxy.ts"), "import { clerkMiddleware } from '@clerk/nextjs/server'\n")

    await adapter.injectCode(dir, secrets, config)

    expect(secrets.instanceId).toBe("ins_by_id")
    expect(readFileSync(join(dir, "proxy.ts"), "utf8")).toContain("clerkMiddleware")
  })

  it("validates the Clerk instance and exposes walkthrough data", async () => {
    const adapter = new ClerkAdapter()
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      id: "ins_valid",
    }), { status: 200 })) as typeof fetch

    const secrets = {
      applicationId: "app_valid",
      instanceId: "ins_valid",
      publishableKey: "pk_valid",
      secretKey: "sk_valid",
      apiToken: "platform-placeholder",
      claimUrl: "https://dashboard.clerk.com/apps/claim?token=claim-placeholder",
    }
    const config = {
      enabled: true,
      mode: "existing" as const,
      applicationName: "web",
    }
    const result = await adapter.validate(secrets, config)
    const walkthrough = await adapter.getWalkthroughData(secrets, config)

    expect(result.success).toBe(true)
    expect(walkthrough.liveStatus.claimUrl).toContain("claim-placeholder")
  })

  it("reports Clerk validation failures", async () => {
    const adapter = new ClerkAdapter()
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response("forbidden", { status: 401 }),
    ) as typeof fetch

    const result = await adapter.validate({
      publishableKey: "pk_valid",
      secretKey: "sk_valid",
      apiToken: "platform-placeholder",
    }, {
      enabled: true,
      mode: "existing",
      applicationName: "web",
    })

    expect(result.success).toBe(false)
    expect(result.details).toContain("HTTP 401")
  })

  it("rejects a Clerk instance response without an id", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      object: "error",
    }), { status: 200 })) as typeof fetch

    const result = await new ClerkAdapter().validate({
      publishableKey: "pk_valid",
      secretKey: "sk_valid",
      apiToken: "platform-placeholder",
    }, {
      enabled: true,
      mode: "existing",
      applicationName: "web",
    })

    expect(result.success).toBe(false)
    expect(result.details).toContain("reachable")
  })

  it("rejects an empty platform token for existing mode", async () => {
    await expect(new ClerkAdapter().provision({
      enabled: true,
      mode: "existing",
      applicationName: "web",
    }, " ")).rejects.toThrow("platform token is empty")
  })

  it("reports an accountless API failure", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response("unavailable", { status: 503 }),
    ) as typeof fetch

    await expect(new ClerkAdapter().provision({
      enabled: true,
      mode: "create",
      applicationName: "web",
    }, "")).rejects.toThrow("HTTP 503")
  })
})

describe("Clerk platform-lab harness", () => {
  it("includes Clerk without importing a vendor SDK", () => {
    const source = buildAllTestHarnessSources()
    expect(source).toContain('"clerk"')
    expect(source).toContain("CLERK_SECRET_KEY")
    expect(source).not.toContain('from "@clerk/')
  })
})
