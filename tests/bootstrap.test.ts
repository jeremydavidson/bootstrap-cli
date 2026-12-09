import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import {
  BetterStackAdapter,
  normalizeOptionalTeamName,
  parseAvailableBetterStackRegions,
  parseAvailableBetterStackTeams,
} from "../src/adapters/betterstack.adapter.js"
import { PostHogAdapter } from "../src/adapters/posthog.adapter.js"
import { ResendAdapter } from "../src/adapters/resend.adapter.js"
import {
  buildSentryTestEnvelope,
  dsnToIngestUrl,
  regionUrlFromSentryToken,
  SentryAdapter,
} from "../src/adapters/sentry.adapter.js"
import { TursoAdapter } from "../src/adapters/turso.adapter.js"
import { parseBootstrapConfig } from "../src/config/schema.js"
import {
  createProject,
  ensureNamedImport,
  writeBoilerplate,
} from "../src/engine/ast.js"
import {
  readEnvFile,
  serializeEnv,
  upsertEnvVars,
} from "../src/engine/env.js"
import { fetchJson, HttpError } from "../src/engine/http.js"
import { detectPackageManager } from "../src/engine/installer.js"
import { runBootstrap } from "../src/engine/runner.js"
import { maskSecrets } from "../src/ui/logger.js"

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
  vi.restoreAllMocks()
  delete process.env.CLOUDFLARE_API_TOKEN
})

describe("BootstrapConfigSchema", () => {
  it("parses a valid non-interactive configuration", () => {
    const config = parseBootstrapConfig({
      targetDir: "/tmp/app",
      services: {
        sentry: {
          enabled: true,
          orgSlug: "acme",
          projectName: "web",
          platform: "javascript-nextjs",
        },
        posthog: {
          enabled: true,
          projectName: "web",
          host: "https://us.i.posthog.com",
        },
      },
      tokens: {
        sentry: "sntrys_test",
        posthog: "phx_test",
      },
      options: {
        dryRun: false,
        skipValidation: true,
        walkthrough: false,
      },
    })

    expect(config.targetDir).toBe("/tmp/app")
    expect(config.services.sentry?.orgSlug).toBe("acme")
    expect(config.options.skipValidation).toBe(true)
    expect(config.options.injectTestHarness).toBe(false)
  })

  it("parses Grafana Cloud and New Relic OpenTelemetry configs", () => {
    const config = parseBootstrapConfig({
      targetDir: "/tmp/app",
      services: {
        grafana: {
          enabled: true,
          mode: "existing",
          orgSlug: "acme",
          stackSlug: "web",
          serviceName: "web",
        },
        newrelic: {
          enabled: true,
          mode: "existing",
          accountId: "1234567",
          region: "us",
          serviceName: "web",
          serviceNamespace: "default",
          deploymentEnvironment: "production",
        },
      },
      tokens: {
        grafana: "glc_test",
        newrelic: "NRAL_test",
      },
    })

    expect(config.services.grafana?.stackSlug).toBe("web")
    expect(config.services.grafana?.exportLogs).toBe(true)
    expect(config.services.newrelic?.accountId).toBe(1234567)
    expect(config.services.newrelic?.deploymentEnvironment).toBe("production")
  })

  it("parses Twilio and Telnyx SMS configs", () => {
    const config = parseBootstrapConfig({
      targetDir: "/tmp/app",
      services: {
        twilio: {
          enabled: true,
          mode: "existing",
          accountSid: "ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          phoneNumber: "+15551234567",
          countryCode: "US",
          friendlyName: "bootstrap-cli",
          testPhone: "+15557654321",
        },
        telnyx: {
          enabled: true,
          mode: "create",
          areaCode: "415",
          countryCode: "US",
          messagingProfileName: "bootstrap-cli",
        },
      },
      tokens: {
        twilio: "auth-token",
        telnyx: "KEY_test",
      },
      options: {
        dryRun: true,
        skipValidation: true,
        walkthrough: false,
      },
    })

    expect(config.services.twilio?.accountSid).toBe("ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")
    expect(config.services.twilio?.phoneNumber).toBe("+15551234567")
    expect(config.services.telnyx?.mode).toBe("create")
    expect(config.services.telnyx?.areaCode).toBe("415")
  })

  it("accepts injectTestHarness in options", () => {
    const config = parseBootstrapConfig({
      targetDir: "/tmp/app",
      services: {
        sentry: {
          enabled: true,
          orgSlug: "acme",
          projectName: "web",
          platform: "javascript-nextjs",
        },
      },
      options: {
        injectTestHarness: true,
      },
    })
    expect(config.options.injectTestHarness).toBe(true)
  })

  it("defaults Brevo DNS apply via Cloudflare to true", () => {
    const config = parseBootstrapConfig({
      targetDir: "/tmp/app",
      services: {
        brevo: {
          enabled: true,
          domain: "example.com",
        },
      },
    })
    expect(config.services.brevo?.applyDnsViaCloudflare).toBe(true)
  })

  it("rejects invalid service ids and malformed URLs", () => {
    expect(() =>
      parseBootstrapConfig({
        targetDir: "/tmp/app",
        services: {
          betterstack: {
            enabled: true,
            monitorUrl: "not-a-url",
            monitorName: "health",
          },
        },
      }),
    ).toThrow()
  })
})

describe("maskSecrets", () => {
  it("masks bearer tokens and common secret prefixes", () => {
    const masked = maskSecrets("Authorization Bearer sntrys_abcdefghijklmnopqrstuvwxyz")
    expect(masked).not.toContain("abcdefghijklmnopqrstuvwxyz")
    expect(masked).toContain("****")
  })
})

describe("env engine", () => {
  it("upserts keys without clobbering unrelated variables", () => {
    const dir = mkdtempSync(join(tmpdir(), "bootstrap-env-"))
    writeFileSync(join(dir, ".env.local"), "KEEP_ME=yes\nFOO=old\n", "utf8")

    upsertEnvVars(dir, { FOO: "new", SENTRY_DSN: "https://x@o.ingest.sentry.io/1" })

    const content = readFileSync(join(dir, ".env.local"), "utf8")
    expect(content).toContain("KEEP_ME=yes")
    expect(content).toContain("FOO=new")
    expect(content).toContain("SENTRY_DSN=")
  })

  it("serializes quoted values when needed", () => {
    const serialized = serializeEnv({}, { GREETING: "hello world" })
    expect(serialized).toContain('GREETING="hello world"')
  })

  it("reads existing env files", () => {
    const dir = mkdtempSync(join(tmpdir(), "bootstrap-env-read-"))
    const path = join(dir, ".env")
    writeFileSync(path, "A=1\nB=two\n", "utf8")
    expect(readEnvFile(path)).toEqual({ A: "1", B: "two" })
  })
})

describe("installer detection", () => {
  it("detects pnpm from lockfile", () => {
    const dir = mkdtempSync(join(tmpdir(), "bootstrap-pm-"))
    writeFileSync(join(dir, "pnpm-lock.yaml"), "", "utf8")
    expect(detectPackageManager(dir)).toBe("pnpm")
  })

  it("falls back to npm when no lockfile exists", () => {
    const dir = mkdtempSync(join(tmpdir(), "bootstrap-pm-"))
    expect(detectPackageManager(dir)).toBe("npm")
  })
})

describe("http client", () => {
  it("parses successful JSON responses", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ ok: true }),
    }) as unknown as typeof fetch

    const data = await fetchJson<{ ok: boolean }>("https://example.com/api")
    expect(data.ok).toBe(true)
  })

  it("retries transient failures then succeeds", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 503,
        text: async () => "unavailable",
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ done: true }),
      })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const data = await fetchJson<{ done: boolean }>("https://example.com/retry", {
      retries: 2,
    })
    expect(data.done).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it("throws HttpError for non-retryable failures", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      text: async () => "bad request",
    }) as unknown as typeof fetch

    await expect(fetchJson("https://example.com/bad")).rejects.toBeInstanceOf(HttpError)
  })
})

describe("ast engine", () => {
  it("writes boilerplate and ensures named imports", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bootstrap-ast-"))
    mkdirSync(join(dir, "app"), { recursive: true })
    const layoutPath = join(dir, "app/layout.tsx")
    writeFileSync(
      layoutPath,
      `export default function RootLayout({ children }: { children: React.ReactNode }) {
  return <html><body>{children}</body></html>
}
`,
      "utf8",
    )

    writeBoilerplate(dir, "lib/demo.ts", "export const demo = true\n")
    expect(readFileSync(join(dir, "lib/demo.ts"), "utf8")).toContain("demo = true")

    const project = createProject(dir)
    const source = project.addSourceFileAtPath(layoutPath)
    ensureNamedImport(source, "@/components/provider", ["AppProvider"])
    await source.save()

    const updated = readFileSync(layoutPath, "utf8")
    expect(updated).toContain('from "@/components/provider"')
    expect(updated).toContain("AppProvider")
  })
})

function jsonOk(body: unknown, status = 200) {
  return {
    ok: true,
    status,
    text: async () => JSON.stringify(body),
  }
}

function jsonErr(status: number, body: string) {
  return {
    ok: false,
    status,
    text: async () => body,
  }
}

describe("SentryAdapter", () => {
  it("reads region_url from org auth tokens", () => {
    const payload = Buffer.from(
      JSON.stringify({ region_url: "https://us.sentry.io" }),
      "utf8",
    ).toString("base64url")
    const token = `sntrys_eyJhbGciOiJIUzI1NiJ9.${payload}.sig_secret`
    expect(regionUrlFromSentryToken(token)).toBe("https://us.sentry.io")
    expect(regionUrlFromSentryToken("sntrys_token")).toBeUndefined()
  })

  it("provisions a project and retrieves a DSN", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonOk({ slug: "acme", links: { regionUrl: "https://sentry.io" } }))
      .mockResolvedValueOnce(jsonOk([]))
      .mockResolvedValueOnce(jsonOk({ id: "1", slug: "web", name: "web" }, 201))
      .mockResolvedValueOnce(jsonOk([
        { dsn: { public: "https://abc@o123.ingest.sentry.io/1" } },
      ]))
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const adapter = new SentryAdapter()
    const secrets = await adapter.provision(
      {
        enabled: true,
        mode: "create",
        orgSlug: "acme",
        projectName: "web",
        platform: "javascript-nextjs",
      },
      "sntrys_token",
    )

    expect(secrets.dsn).toContain("ingest.sentry.io")
    expect(secrets.projectSlug).toBe("web")
    expect(secrets.apiBaseUrl).toBe("https://sentry.io")
  })

  it("retries US region host after sentry.io returns 403", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? "GET"
      if (url.startsWith("https://sentry.io/")) {
        return jsonErr(403, "Invalid region")
      }
      if (url === "https://us.sentry.io/api/0/organizations/acme/?detailed=0") {
        return jsonOk({
          slug: "acme",
          links: { regionUrl: "https://us.sentry.io" },
        })
      }
      if (url === "https://us.sentry.io/api/0/organizations/acme/teams/" && method === "GET") {
        return jsonOk([{ slug: "acme", name: "acme" }])
      }
      if (url.includes("/teams/acme/acme/projects/") && method === "POST") {
        return jsonOk({ id: "42", slug: "setup-tailwind", name: "setup-tailwind" }, 201)
      }
      if (url.endsWith("/keys/") && method === "GET") {
        return jsonOk([
          { dsn: { public: "https://abc@o123.ingest.us.sentry.io/42" } },
        ])
      }
      return jsonErr(404, `unmocked ${method} ${url}`)
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const adapter = new SentryAdapter()
    const secrets = await adapter.provision(
      {
        enabled: true,
        mode: "create",
        orgSlug: "acme",
        projectName: "setup-tailwind",
        platform: "javascript-nextjs",
      },
      "sntrys_token",
    )

    expect(secrets.apiBaseUrl).toBe("https://us.sentry.io")
    expect(secrets.projectSlug).toBe("setup-tailwind")
    expect(secrets.dsn).toContain("ingest.us.sentry.io")
  })

  it("uses an existing project when mode is existing", async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce(jsonOk({ slug: "acme", links: { regionUrl: "https://sentry.io" } }))
      .mockResolvedValueOnce(jsonOk({ id: "9", slug: "setup-next", name: "setup-next" }))
      .mockResolvedValueOnce(jsonOk([
        { dsn: { public: "https://abc@o123.ingest.sentry.io/9" } },
      ])) as unknown as typeof fetch

    const adapter = new SentryAdapter()
    const secrets = await adapter.provision(
      {
        enabled: true,
        mode: "existing",
        orgSlug: "acme",
        projectName: "setup-next",
        projectSlug: "setup-next",
        platform: "javascript-nextjs",
      },
      "sntrys_token",
    )
    expect(secrets.projectSlug).toBe("setup-next")
    expect(secrets.dsn).toContain("/9")
  })

  it("matches an existing project from the org list after a 403 on GET by slug", async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce(jsonOk({
        slug: "acme",
        links: { regionUrl: "https://us.sentry.io" },
      }))
      .mockResolvedValueOnce(jsonErr(403, "Forbidden"))
      .mockResolvedValueOnce(jsonOk([
        { id: "9", slug: "setup-tailwind", name: "setup-tailwind" },
      ]))
      .mockResolvedValueOnce(jsonOk([
        { dsn: { public: "https://abc@o123.ingest.us.sentry.io/9" } },
      ])) as unknown as typeof fetch

    const adapter = new SentryAdapter()
    const secrets = await adapter.provision(
      {
        enabled: true,
        mode: "existing",
        orgSlug: "acme",
        projectName: "setup-tailwind",
        projectSlug: "setup-tailwind",
        platform: "javascript-nextjs",
      },
      "sntrys_token",
    )
    expect(secrets.projectSlug).toBe("setup-tailwind")
    expect(secrets.apiBaseUrl).toBe("https://us.sentry.io")
  })

  it("ignores placeholder team slugs and defaults to the org slug", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? "GET"
      if (url.includes("/organizations/acme/?detailed=0")) {
        return jsonOk({
          slug: "acme",
          links: { regionUrl: "https://us.sentry.io" },
        })
      }
      if (url.includes("/organizations/acme/teams/") && method === "GET") {
        return jsonOk([{ slug: "acme", name: "acme" }])
      }
      if (url.includes("/teams/acme/acme/projects/") && method === "POST") {
        return jsonOk({ id: "42", slug: "setup-tailwind", name: "setup-tailwind" }, 201)
      }
      if (url.endsWith("/keys/") && method === "GET") {
        return jsonOk([
          { dsn: { public: "https://abc@o123.ingest.us.sentry.io/42" } },
        ])
      }
      return jsonErr(404, `unmocked ${method} ${url}`)
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const adapter = new SentryAdapter()
    const secrets = await adapter.provision(
      {
        enabled: true,
        mode: "create",
        orgSlug: "acme",
        projectName: "setup-tailwind",
        teamSlug: "my-team",
        platform: "javascript-nextjs",
      },
      "sntrys_token",
    )

    expect(secrets.projectSlug).toBe("setup-tailwind")
    expect(fetchMock.mock.calls.some(([request, init]) => {
      const url = String(request)
      return url.includes("/teams/acme/acme/projects/")
        && (init?.method ?? "GET") === "POST"
    })).toBe(true)
  })

  it("builds a valid ingest envelope", () => {
    const dsn = "https://pubkey@o123.ingest.sentry.io/456"
    expect(dsnToIngestUrl(dsn)).toBe("https://o123.ingest.sentry.io/api/456/envelope/")
    const envelope = buildSentryTestEnvelope(dsn)
    expect(envelope.split("\n")).toHaveLength(3)
  })

  it("injects sentry env vars and config files", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bootstrap-sentry-"))
    writeFileSync(join(dir, "package.json"), "{}", "utf8")
    const adapter = new SentryAdapter()
    await adapter.injectCode(
      dir,
      {
        dsn: "https://abc@o123.ingest.sentry.io/1",
        projectId: "1",
        projectSlug: "web",
        orgSlug: "acme",
        authToken: "token",
        apiBaseUrl: "https://sentry.io",
      },
      {
        enabled: true,
        mode: "create",
        orgSlug: "acme",
        projectName: "web",
        platform: "javascript-nextjs",
      },
    )

    const env = readFileSync(join(dir, ".env.local"), "utf8")
    expect(env).toContain("SENTRY_DSN=")
    expect(readFileSync(join(dir, "sentry.client.config.ts"), "utf8")).toContain("Sentry.init")
  })
})

describe("PostHogAdapter", () => {
  it("provisions a project and emits a validation event", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        text: async () => JSON.stringify({ id: 42, name: "web", api_token: "phc_test" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ status: 1 }),
      })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const adapter = new PostHogAdapter()
    const secrets = await adapter.provision(
      {
        enabled: true,
        mode: "create",
        projectName: "web",
        host: "https://us.i.posthog.com",
      },
      "phx_personal",
    )
    expect(secrets.apiKey).toBe("phc_test")

    const result = await adapter.validate(secrets, {
      enabled: true,
      mode: "create",
      projectName: "web",
      host: "https://us.i.posthog.com",
    })
    expect(result.success).toBe(true)
  })

  it("uses an existing project when mode is existing", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ id: 319386, name: "Default project", api_token: "phc_existing" }),
    }) as unknown as typeof fetch

    const adapter = new PostHogAdapter()
    const secrets = await adapter.provision(
      {
        enabled: true,
        mode: "existing",
        projectName: "Default project",
        existingProjectId: "319386",
        host: "https://us.i.posthog.com",
      },
      "phx_personal",
    )
    expect(secrets.projectId).toBe("319386")
    expect(secrets.apiKey).toBe("phc_existing")
  })

  it("falls back to the sole existing project when create hits plan limits", async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 403,
        text: async () =>
          JSON.stringify({
            type: "authentication_error",
            code: "permission_denied",
            detail: "You have reached the maximum limit of allowed projects for your current plan.",
          }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify([{ id: 1, name: "Default project", api_token: "phc_only" }]),
      }) as unknown as typeof fetch

    const adapter = new PostHogAdapter()
    const secrets = await adapter.provision(
      {
        enabled: true,
        mode: "create",
        projectName: "another",
        host: "https://us.i.posthog.com",
      },
      "phx_personal",
    )
    expect(secrets.projectId).toBe("1")
    expect(secrets.apiKey).toBe("phc_only")
  })
})

describe("ResendAdapter", () => {
  it("provisions a domain and api key", async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        text: async () => JSON.stringify({ id: "dom_1", name: "example.com", status: "not_started" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        text: async () => JSON.stringify({ id: "key_1", token: "re_test_token", name: "bootstrap-cli" }),
      }) as unknown as typeof fetch

    const adapter = new ResendAdapter()
    const secrets = await adapter.provision(
      {
        enabled: true,
        domain: "example.com",
        apiKeyName: "bootstrap-cli",
      },
      "re_master",
    )
    expect(secrets.apiKey).toBe("re_test_token")
    expect(secrets.domainName).toBe("example.com")
  })
})

describe("BetterStackAdapter", () => {
  it("ignores placeholder team names and defaults to Your team", () => {
    expect(normalizeOptionalTeamName("optional")).toBeUndefined()
    expect(normalizeOptionalTeamName("Your team")).toBe("Your team")
    expect(parseAvailableBetterStackTeams(
      'Team "optional" not found. Available teams: "Your team"',
    )).toEqual(["Your team"])
    expect(parseAvailableBetterStackRegions(
      "Data region 'us_west' is invalid. Valid options: 'germany'",
    )).toEqual(["germany"])
  })

  it("creates a monitor, telemetry source, and errors application", async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? "GET"
      if (url.startsWith("https://uptime.betterstack.com/api/v2/monitors") && method === "GET") {
        return jsonOk({ data: [] })
      }
      if (url === "https://uptime.betterstack.com/api/v2/monitors" && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { team_name?: string }
        expect(body.team_name).toBe("Your team")
        return jsonOk({
          data: {
            id: "mon_1",
            attributes: {
              status: "pending",
              url: "https://example.com/health",
              team_name: "Your team",
            },
          },
        }, 201)
      }
      if (url.startsWith("https://telemetry.betterstack.com/api/v1/sources") && method === "GET") {
        return jsonOk({ data: [] })
      }
      if (url === "https://telemetry.betterstack.com/api/v1/sources" && method === "POST") {
        return jsonOk({
          data: {
            id: "src_1",
            attributes: {
              name: "Health",
              token: "source_token",
              ingesting_host: "s1.us-west.betterstackdata.com",
            },
          },
        }, 201)
      }
      if (url.startsWith("https://errors.betterstack.com/api/v1/applications") && method === "GET") {
        return jsonOk({ data: [] })
      }
      if (url === "https://errors.betterstack.com/api/v1/applications" && method === "POST") {
        return jsonOk({
          data: {
            id: "app_1",
            attributes: {
              name: "Health",
              token: "app_token",
              js_tag_token: "js_tag_1",
              ingesting_host: "e1.us-west.betterstackdata.com",
            },
          },
        }, 201)
      }
      return jsonErr(404, `unmocked ${method} ${url}`)
    }) as unknown as typeof fetch

    const adapter = new BetterStackAdapter()
    const secrets = await adapter.provision(
      {
        enabled: true,
        monitorUrl: "https://example.com/health",
        monitorName: "Health",
        checkFrequency: 180,
        dataRegion: "us_west",
        teamName: "optional",
      },
      "bs_token",
    )
    expect(secrets.monitorId).toBe("mon_1")
    expect(secrets.sourceId).toBe("src_1")
    expect(secrets.sourceToken).toBe("source_token")
    expect(secrets.applicationId).toBe("app_1")
    expect(secrets.jsTagToken).toBe("js_tag_1")
  })

  it("retries telemetry source create with the org's valid data region", async () => {
    let sourcePosts = 0
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? "GET"
      if (url.startsWith("https://uptime.betterstack.com/api/v2/monitors") && method === "GET") {
        return jsonOk({ data: [] })
      }
      if (url === "https://uptime.betterstack.com/api/v2/monitors" && method === "POST") {
        return jsonOk({
          data: {
            id: "mon_1",
            attributes: {
              status: "pending",
              url: "https://example.com/health",
              team_name: "Your team",
            },
          },
        }, 201)
      }
      if (url.startsWith("https://telemetry.betterstack.com/api/v1/sources") && method === "GET") {
        return jsonOk({ data: [] })
      }
      if (url === "https://telemetry.betterstack.com/api/v1/sources" && method === "POST") {
        sourcePosts += 1
        const body = JSON.parse(String(init?.body ?? "{}")) as { data_region?: string }
        if (body.data_region === "us_west") {
          return jsonErr(
            422,
            JSON.stringify({
              errors: [
                "Data region 'us_west' is invalid or not available for your organization. Valid options: 'germany'",
              ],
              invalid_attributes: ["data_region"],
            }),
          )
        }
        expect(body.data_region).toBe("germany")
        return jsonOk({
          data: {
            id: "src_eu",
            attributes: {
              name: "Health",
              token: "source_token",
              ingesting_host: "s1.eu-nbg-2.betterstackdata.com",
            },
          },
        }, 201)
      }
      if (url.startsWith("https://errors.betterstack.com/api/v1/applications") && method === "GET") {
        return jsonOk({ data: [] })
      }
      if (url === "https://errors.betterstack.com/api/v1/applications" && method === "POST") {
        return jsonOk({
          data: {
            id: "app_1",
            attributes: {
              name: "Health",
              token: "app_token",
              js_tag_token: "js_tag_1",
              ingesting_host: "e1.eu-nbg-2.betterstackdata.com",
            },
          },
        }, 201)
      }
      return jsonErr(404, `unmocked ${method} ${url}`)
    }) as unknown as typeof fetch

    const adapter = new BetterStackAdapter()
    const secrets = await adapter.provision(
      {
        enabled: true,
        monitorUrl: "https://example.com/health",
        monitorName: "Health",
        checkFrequency: 180,
        dataRegion: "us_west",
        teamName: "Your team",
      },
      "bs_token",
    )
    expect(sourcePosts).toBe(2)
    expect(secrets.sourceId).toBe("src_eu")
    expect(secrets.ingestingHost).toContain("eu-nbg-2")
  })
})

describe("TursoAdapter", () => {
  it("creates a database and auth token", async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            Database: { Name: "my-app-db", Hostname: "my-app-db-acme.turso.io" },
          }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ jwt: "eyJtest" }),
      }) as unknown as typeof fetch

    const adapter = new TursoAdapter()
    const secrets = await adapter.provision(
      {
        enabled: true,
        orgSlug: "acme",
        databaseName: "my-app-db",
        group: "default",
        location: "aws-us-east-1",
      },
      "turso_token",
    )
    expect(secrets.databaseUrl).toBe("libsql://my-app-db-acme.turso.io")
    expect(secrets.authToken).toBe("eyJtest")
  })
})

describe("runBootstrap dry-run pipeline", () => {
  it("runs non-interactive dry-run without calling vendor APIs", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bootstrap-run-"))
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "app" }), "utf8")
    writeFileSync(join(dir, "package-lock.json"), "{}", "utf8")

    const fetchSpy = vi.fn()
    globalThis.fetch = fetchSpy as unknown as typeof fetch

    const result = await runBootstrap({
      targetDir: dir,
      services: {
        sentry: {
          enabled: true,
          mode: "create",
          orgSlug: "acme",
          projectName: "web",
          platform: "javascript-nextjs",
        },
      },
      tokens: {
        sentry: "sntrys_test",
      },
      options: {
        dryRun: true,
        skipValidation: false,
        walkthrough: false,
        injectTestHarness: false,
        upgradeNext: false,
        allowUnsupportedNext: false,
      },
    })

    expect(result.provisioned).toEqual(["sentry"])
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it("logs a dry-run platform test harness inject", async () => {
    const info = vi.spyOn(console, "log").mockImplementation(() => undefined)
    await runBootstrap({
      targetDir: "/tmp",
      services: {
        sentry: {
          enabled: true,
          mode: "create",
          orgSlug: "acme",
          projectName: "web",
          platform: "javascript-nextjs",
        },
      },
      tokens: { sentry: "sntrys_test" },
      options: {
        dryRun: true,
        skipValidation: true,
        walkthrough: false,
        injectTestHarness: true,
        upgradeNext: false,
        allowUnsupportedNext: false,
      },
    })
    const messages = info.mock.calls.map((call) => String(call[1] ?? call[0]))
    expect(messages.some((message) => message.includes("platform test harness"))).toBe(true)
  })

  it("records a missing master token and continues to other services", async () => {
    const result = await runBootstrap({
      targetDir: "/tmp",
      services: {
        sentry: {
          enabled: true,
          mode: "create",
          orgSlug: "acme",
          projectName: "web",
          platform: "javascript-nextjs",
        },
        posthog: {
          enabled: true,
          mode: "create",
          projectName: "web",
          host: "https://us.i.posthog.com",
        },
      },
      tokens: {
        posthog: "phx_test",
      },
      options: {
        dryRun: true,
        skipValidation: true,
        walkthrough: false,
        injectTestHarness: false,
        upgradeNext: false,
        allowUnsupportedNext: false,
      },
    })

    expect(result.failed).toEqual(["sentry"])
    expect(result.provisioned).toEqual(["posthog"])
    expect(result.outcomes.some((o) =>
      o.service === "sentry"
      && !o.success
      && /Missing master token/.test(o.details),
    )).toBe(true)
  })
})

describe("Cloudflare DNS", () => {
  it("normalizes record names and TXT content", async () => {
    const {
      cloudflareRecordName,
      normalizeTxtContent,
      quoteTxtContent,
    } = await import("../src/engine/cloudflare-dns.js")

    expect(cloudflareRecordName("@", "example.com")).toBe("example.com")
    expect(cloudflareRecordName("", "example.com")).toBe("example.com")
    expect(cloudflareRecordName("example.com", "example.com")).toBe("example.com")
    expect(cloudflareRecordName("_dmarc", "example.com")).toBe("_dmarc.example.com")
    expect(cloudflareRecordName("_dmarc.example.com", "example.com")).toBe("_dmarc.example.com")
    expect(normalizeTxtContent("\"brevo-code:abc\"")).toBe("brevo-code:abc")
    expect(quoteTxtContent("brevo-code:abc")).toBe("\"brevo-code:abc\"")
    expect(quoteTxtContent("\"brevo-code:abc\"")).toBe("\"brevo-code:abc\"")
  })

  it("returns a configured or env Cloudflare token without prompting", async () => {
    const { promptCloudflareApiToken } = await import("../src/engine/cloudflare-dns.js")
    expect(await promptCloudflareApiToken("  pasted-token  ")).toBe("pasted-token")

    process.env.CLOUDFLARE_API_TOKEN = "env-token"
    expect(await promptCloudflareApiToken()).toBe("env-token")
    delete process.env.CLOUDFLARE_API_TOKEN
    expect(await promptCloudflareApiToken()).toBeUndefined()
  })

  it("creates, updates, and skips unchanged Cloudflare TXT records", async () => {
    const created: Array<Record<string, unknown>> = []
    const patched: Array<Record<string, unknown>> = []
    const {
      upsertCloudflareDnsRecords,
    } = await import("../src/engine/cloudflare-dns.js")

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? "GET").toUpperCase()
      const jsonOk = (result: unknown) => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ success: true, result }),
      })

      if (url.includes("/user/tokens/verify")) {
        return jsonOk({ id: "tok", status: "active" })
      }
      if (url.includes("/zones?") && method === "GET") {
        return jsonOk([{ id: "zone1", name: "example.com" }])
      }
      if (url.includes("/dns_records") && method === "GET") {
        if (url.includes("name=example.com")) {
          return jsonOk([
            {
              id: "r1",
              type: "TXT",
              name: "example.com",
              content: "brevo-code:old",
            },
          ])
        }
        if (url.includes("name=_dmarc.example.com")) {
          return jsonOk([
            {
              id: "r2",
              type: "TXT",
              name: "_dmarc.example.com",
              content: "\"v=DMARC1; p=none\"",
            },
          ])
        }
        return jsonOk([])
      }
      if (url.includes("/dns_records") && method === "PATCH") {
        patched.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>)
        return jsonOk({
          id: "r1",
          type: "TXT",
          name: "example.com",
          content: "brevo-code:new",
        })
      }
      if (url.includes("/dns_records") && method === "POST") {
        created.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>)
        return jsonOk({
          id: "r3",
          type: "TXT",
          name: "mail._domainkey.example.com",
          content: "k=rsa;p=TEST",
        })
      }
      throw new Error(`Unexpected ${method} ${url}`)
    }) as unknown as typeof fetch

    const result = await upsertCloudflareDnsRecords("cf-token", "example.com", [
      { type: "TXT", hostName: "@", value: "brevo-code:new" },
      { type: "TXT", hostName: "_dmarc", value: "v=DMARC1; p=none" },
      { type: "TXT", hostName: "mail._domainkey", value: "k=rsa;p=TEST" },
    ])

    expect(result.applied).toBe(true)
    expect(result.updated).toBe(1)
    expect(result.unchanged).toBe(1)
    expect(result.created).toBe(1)
    expect(patched[0]?.content).toBe("\"brevo-code:new\"")
    expect(created[0]?.name).toBe("mail._domainkey.example.com")
  })

  it("quotes existing unquoted TXT records so Cloudflare dashboard warnings clear", async () => {
    const patched: Array<Record<string, unknown>> = []
    const { upsertCloudflareDnsRecords } = await import("../src/engine/cloudflare-dns.js")
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? "GET").toUpperCase()
      const jsonOk = (result: unknown) => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ success: true, result }),
      })
      if (url.includes("/user/tokens/verify")) {
        return jsonOk({ status: "active" })
      }
      if (url.includes("/zones?")) {
        return jsonOk([{ id: "zone1", name: "example.com" }])
      }
      if (method === "GET") {
        return jsonOk([
          {
            id: "r1",
            type: "TXT",
            name: "example.com",
            content: "brevo-code:abc",
          },
        ])
      }
      patched.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>)
      return jsonOk({
        id: "r1",
        type: "TXT",
        name: "example.com",
        content: "\"brevo-code:abc\"",
      })
    }) as unknown as typeof fetch

    const result = await upsertCloudflareDnsRecords("cf-token", "example.com", [
      { type: "TXT", hostName: "@", value: "brevo-code:abc" },
    ])
    expect(result.updated).toBe(1)
    expect(result.unchanged).toBe(0)
    expect(patched[0]?.content).toBe("\"brevo-code:abc\"")
  })

  it("creates CNAME records as DNS-only without quoting the target", async () => {
    const created: Array<Record<string, unknown>> = []
    const { upsertCloudflareDnsRecords } = await import("../src/engine/cloudflare-dns.js")
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? "GET").toUpperCase()
      const jsonOk = (result: unknown) => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ success: true, result }),
      })
      if (url.includes("/user/tokens/verify")) {
        return jsonOk({ status: "active" })
      }
      if (url.includes("/zones?")) {
        return jsonOk([{ id: "zone1", name: "example.com" }])
      }
      if (method === "GET") {
        return jsonOk([])
      }
      created.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>)
      return jsonOk({
        id: "c1",
        type: "CNAME",
        name: "brevo1._domainkey.example.com",
        content: "b1.example-com.dkim.brevo.com",
      })
    }) as unknown as typeof fetch

    const result = await upsertCloudflareDnsRecords("cf-token", "example.com", [
      { type: "CNAME", hostName: "brevo1._domainkey", value: "b1.example-com.dkim.brevo.com" },
    ])
    expect(result.created).toBe(1)
    expect(created[0]?.content).toBe("b1.example-com.dkim.brevo.com")
    expect(created[0]?.proxied).toBe(false)
  })

  it("creates unrelated TXT records when no matching purpose exists", async () => {
    const { upsertCloudflareDnsRecords } = await import("../src/engine/cloudflare-dns.js")
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? "GET").toUpperCase()
      const jsonOk = (result: unknown) => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ success: true, result }),
      })
      if (url.includes("/user/tokens/verify")) {
        return jsonOk({ status: "active" })
      }
      if (url.includes("/zones?")) {
        return jsonOk([{ id: "zone1", name: "example.com" }])
      }
      if (method === "GET") {
        return jsonOk([
          {
            id: "r-other",
            type: "TXT",
            name: "example.com",
            content: "unrelated",
          },
        ])
      }
      return jsonOk({
        id: "r-new",
        type: "TXT",
        name: "example.com",
        content: "hello-world",
      })
    }) as unknown as typeof fetch

    const result = await upsertCloudflareDnsRecords("cf-token", "example.com", [
      { type: "TXT", hostName: "@", value: "hello-world" },
    ])
    expect(result.created).toBe(1)
    expect(result.updated).toBe(0)
  })

  it("reports a missing Cloudflare zone without mutating records", async () => {
    const { upsertCloudflareDnsRecords } = await import("../src/engine/cloudflare-dns.js")
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes("/user/tokens/verify")) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ success: true, result: { status: "active" } }),
        }
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ success: true, result: [] }),
      }
    }) as unknown as typeof fetch

    const result = await upsertCloudflareDnsRecords("cf-token", "missing.example", [
      { type: "TXT", hostName: "@", value: "brevo-code:abc" },
    ])
    expect(result.applied).toBe(false)
    expect(result.details).toMatch(/No Cloudflare zone/)
  })
})
