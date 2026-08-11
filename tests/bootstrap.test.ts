import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import { BetterStackAdapter } from "../src/adapters/betterstack.adapter.js"
import { PostHogAdapter } from "../src/adapters/posthog.adapter.js"
import { ResendAdapter } from "../src/adapters/resend.adapter.js"
import {
  buildSentryTestEnvelope,
  dsnToIngestUrl,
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

describe("SentryAdapter", () => {
  it("provisions a project and retrieves a DSN", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        text: async () => JSON.stringify({ id: "1", slug: "web", name: "web" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify([
            { dsn: { public: "https://abc@o123.ingest.sentry.io/1" } },
          ]),
      })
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
  })

  it("uses an existing project when mode is existing", async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ id: "9", slug: "setup-next", name: "setup-next" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify([
            { dsn: { public: "https://abc@o123.ingest.sentry.io/9" } },
          ]),
      }) as unknown as typeof fetch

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
  it("creates an HTTP monitor", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 201,
      text: async () =>
        JSON.stringify({
          data: {
            id: "mon_1",
            attributes: { status: "pending", url: "https://example.com" },
          },
        }),
    }) as unknown as typeof fetch

    const adapter = new BetterStackAdapter()
    const secrets = await adapter.provision(
      {
        enabled: true,
        monitorUrl: "https://example.com/health",
        monitorName: "Health",
        checkFrequency: 180,
      },
      "bs_token",
    )
    expect(secrets.monitorId).toBe("mon_1")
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
      },
    })

    expect(result.provisioned).toEqual(["sentry"])
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it("records a missing master token and continues to other services", async () => {
    const result = await runBootstrap({
      targetDir: "/tmp",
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
        posthog: "phx_test",
      },
      options: {
        dryRun: true,
        skipValidation: true,
        walkthrough: false,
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
