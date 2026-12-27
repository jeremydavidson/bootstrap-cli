import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("../src/engine/installer.js", async (importOriginal) => {
  const actual = await importOriginal() as {
    installPackages: (
      targetDir: string,
      packages: string[],
      preferred?: "pnpm" | "npm" | "yarn" | "bun",
      dryRun?: boolean,
    ) => Promise<"pnpm" | "npm" | "yarn" | "bun">
    detectPackageManager: (
      targetDir: string,
      preferred?: "pnpm" | "npm" | "yarn" | "bun",
    ) => "pnpm" | "npm" | "yarn" | "bun"
  }
  return {
    ...actual,
    installPackages: vi.fn(async (
      targetDir: string,
      packages: string[],
      preferred?: "pnpm" | "npm" | "yarn" | "bun",
      dryRun = false,
    ) => {
      if (dryRun || packages.length === 0) {
        return actual.installPackages(targetDir, packages, preferred, true)
      }
      return preferred ?? actual.detectPackageManager(targetDir)
    }),
  }
})

import { BetterStackAdapter } from "../src/adapters/betterstack.adapter.js"
import { extractBrevoDnsRecords } from "../src/adapters/brevo.adapter.js"
import { GrafanaAdapter } from "../src/adapters/grafana.adapter.js"
import { listAdapters } from "../src/adapters/index.js"
import { NewRelicAdapter } from "../src/adapters/newrelic.adapter.js"
import { otlpAdapter } from "../src/adapters/otlp.adapter.js"
import { PostHogAdapter } from "../src/adapters/posthog.adapter.js"
import { ResendAdapter } from "../src/adapters/resend.adapter.js"
import { SentryAdapter } from "../src/adapters/sentry.adapter.js"
import { TelnyxAdapter } from "../src/adapters/telnyx.adapter.js"
import { TursoAdapter } from "../src/adapters/turso.adapter.js"
import { TwilioAdapter } from "../src/adapters/twilio.adapter.js"
import {
  createProject,
  ensureDefaultImport,
  ensureInitCall,
  findEntrypoint,
  wrapWithProvider,
} from "../src/engine/ast.js"
import { detectPackageManager, installPackages } from "../src/engine/installer.js"
import {
  buildSavedBootstrapConfig,
  readExistingBootstrapConfig,
  runBootstrap,
  saveBootstrapConfig,
  saveBootstrapSecrets,
} from "../src/engine/runner.js"
import { logger } from "../src/ui/logger.js"
import { renderWalkthrough } from "../src/ui/walkthrough.js"

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
  vi.restoreAllMocks()
  delete process.env.CLOUDFLARE_API_TOKEN
})

describe("adapter registry", () => {
  it("lists every registered service adapter", () => {
    const adapters = listAdapters()
    expect(adapters.map((a) => a.id).sort()).toEqual([
      "algolia",
      "better-auth",
      "betterstack",
      "brevo",
      "clerk",
      "datadog",
      "grafana",
      "neon",
      "newrelic",
      "otlp",
      "posthog",
      "r2",
      "resend",
      "s3",
      "sentry",
      "ses",
      "stripe",
      "supabase",
      "telnyx",
      "turso",
      "twilio",
      "upstash",
      "vercel-analytics",
    ])
  })
})

describe("generic OTLP adapter", () => {
  it("builds bearer headers and exposes the configured endpoint", async () => {
    const config = {
      enabled: true,
      endpoint: "https://collector.example.com",
      headers: {},
      serviceName: "web",
      deploymentEnvironment: "development" as const,
      exportLogs: true,
      exportMetrics: true,
      captureConsoleLogs: true,
    }
    const secrets = await otlpAdapter.provision(config, "token")
    const walkthrough = await otlpAdapter.getWalkthroughData(secrets, config)

    expect(secrets.headers).toBe("Authorization=Bearer%20token")
    expect(walkthrough.dashboardUrl).toBe("https://collector.example.com/v1/traces")
  })

  it("injects shared OpenTelemetry configuration and validates signals", async () => {
    const targetDir = mkdtempSync(join(tmpdir(), "bootstrap-otlp-"))
    const config = {
      enabled: true,
      endpoint: "https://collector.example.com",
      headers: { "x-api-key": "configured" },
      serviceName: "web",
      serviceNamespace: "example",
      deploymentEnvironment: "preview" as const,
      exportLogs: true,
      exportMetrics: true,
      captureConsoleLogs: false,
    }
    const secrets = await otlpAdapter.provision(config, "")
    await otlpAdapter.injectCode(targetDir, secrets, config)
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => "",
    }) as unknown as typeof fetch

    const result = await otlpAdapter.validate(secrets, config)
    const env = readFileSync(join(targetDir, ".env.local"), "utf8")

    expect(result.success).toBe(true)
    expect(env).toContain("OTEL_EXPORTER_OTLP_ENDPOINT=https://collector.example.com")
    expect(env).toContain("OTEL_CAPTURE_CONSOLE=false")
    expect(readFileSync(join(targetDir, "lib", "otel.ts"), "utf8")).toContain(
      "registerOTel",
    )
  })
})

describe("Sentry validate and walkthrough", () => {
  it("validates via ingest envelope and returns walkthrough data", async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => "",
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ status: "active", name: "web" }),
      }) as unknown as typeof fetch

    const adapter = new SentryAdapter()
    const secrets = {
      dsn: "https://abc@o123.ingest.sentry.io/1",
      projectId: "1",
      projectSlug: "web",
      orgSlug: "acme",
      authToken: "token",
      apiBaseUrl: "https://sentry.io",
    }
    const config = {
      enabled: true,
      mode: "create" as const,
      orgSlug: "acme",
      projectName: "web",
      platform: "javascript-nextjs" as const,
    }

    const validation = await adapter.validate(secrets, config)
    expect(validation.success).toBe(true)

    const walkthrough = await adapter.getWalkthroughData(secrets, config)
    expect(walkthrough.dashboardUrl).toContain("sentry.io")
    expect(walkthrough.resourceName).toBe("acme/web")
  })

  it("reports validation failure when ingest rejects", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 403,
      text: async () => "forbidden",
    }) as unknown as typeof fetch

    const adapter = new SentryAdapter()
    const result = await adapter.validate(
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
    expect(result.success).toBe(false)
  })
})

describe("PostHog inject and walkthrough", () => {
  it("writes posthog helpers and fetches walkthrough data", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bootstrap-ph-"))
    mkdirSync(join(dir, "app"), { recursive: true })
    writeFileSync(
      join(dir, "app/layout.tsx"),
      `export default function RootLayout({ children }: { children: React.ReactNode }) {
  return <html><body>{children}</body></html>
}
`,
      "utf8",
    )

    const adapter = new PostHogAdapter()
    const secrets = {
      apiKey: "phc_test",
      projectId: "42",
      host: "https://us.i.posthog.com",
      personalApiKey: "phx_test",
    }
    const config = {
      enabled: true,
      mode: "create" as const,
      projectName: "web",
      host: "https://us.i.posthog.com",
    }

    await adapter.injectCode(dir, secrets, config)
    expect(readFileSync(join(dir, "lib/posthog.ts"), "utf8")).toContain("PostHog")
    expect(readFileSync(join(dir, "components/posthog-provider.tsx"), "utf8"))
      .toContain("PostHogProvider")

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ id: 42, name: "web" }),
    }) as unknown as typeof fetch

    const data = await adapter.getWalkthroughData(secrets, config)
    expect(data.resourceName).toBe("web")
  })
})

describe("Resend validate inject walkthrough", () => {
  it("skips email when no test recipient is set", async () => {
    const adapter = new ResendAdapter()
    const result = await adapter.validate(
      {
        apiKey: "re_test",
        domainId: "dom_1",
        domainName: "example.com",
        masterToken: "re_master",
      },
      {
        enabled: true,
        domain: "example.com",
        apiKeyName: "bootstrap-cli",
      },
    )
    expect(result.success).toBe(true)
    expect(result.details).toContain("Skipped")
  })

  it("sends a test email and loads domain status", async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ id: "email_1" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({ id: "dom_1", name: "example.com", status: "verified" }),
      }) as unknown as typeof fetch

    const adapter = new ResendAdapter()
    const secrets = {
      apiKey: "re_test",
      domainId: "dom_1",
      domainName: "example.com",
      masterToken: "re_master",
    }
    const config = {
      enabled: true,
      domain: "example.com",
      apiKeyName: "bootstrap-cli",
      testEmail: "you@example.com",
    }

    const validation = await adapter.validate(secrets, config)
    expect(validation.success).toBe(true)

    const dir = mkdtempSync(join(tmpdir(), "bootstrap-resend-"))
    await adapter.injectCode(dir, secrets, config)
    expect(readFileSync(join(dir, "lib/resend.ts"), "utf8")).toContain("Resend")

    const walkthrough = await adapter.getWalkthroughData(secrets, config)
    expect(walkthrough.liveStatus.dnsStatus).toBe("verified")
  })
})

describe("Twilio validate inject walkthrough", () => {
  const accountSid = "ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

  it("skips SMS when no test recipient is set", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ sid: accountSid, status: "active" }),
    }) as unknown as typeof fetch

    const adapter = new TwilioAdapter()
    const result = await adapter.validate(
      {
        accountSid,
        authToken: "auth",
        phoneNumber: "+15551234567",
        phoneNumberSid: "PNaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      },
      {
        enabled: true,
        mode: "existing",
        accountSid,
        phoneNumber: "+15551234567",
        countryCode: "US",
        friendlyName: "bootstrap-cli",
      },
    )
    expect(result.success).toBe(true)
    expect(result.details).toContain("Skipped")
  })

  it("provisions an existing number, injects helpers, and walks through", async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ sid: accountSid, status: "active" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          incoming_phone_numbers: [{
            sid: "PNaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            phone_number: "+15551234567",
          }],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          sid: "SKaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          secret: "secret",
          friendly_name: "bootstrap-cli",
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ sid: "SMaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          sid: "PNaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          phone_number: "+15551234567",
        }),
      }) as unknown as typeof fetch

    const adapter = new TwilioAdapter()
    const config = {
      enabled: true,
      mode: "existing" as const,
      accountSid,
      phoneNumber: "+15551234567",
      countryCode: "US",
      friendlyName: "bootstrap-cli",
      testPhone: "+15557654321",
    }

    const secrets = await adapter.provision(config, "auth-token")
    expect(secrets.phoneNumber).toBe("+15551234567")
    expect(secrets.apiKeySid).toBe("SKaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")

    const dir = mkdtempSync(join(tmpdir(), "bootstrap-twilio-"))
    await adapter.injectCode(dir, secrets, config)
    expect(readFileSync(join(dir, "lib/twilio.ts"), "utf8")).toContain("twilio")
    expect(readFileSync(join(dir, ".env.local"), "utf8")).toContain("TWILIO_ACCOUNT_SID")

    const validation = await adapter.validate(secrets, config)
    expect(validation.success).toBe(true)
    expect(validation.details).toContain("Queued test SMS")

    const walkthrough = await adapter.getWalkthroughData(secrets, config)
    expect(walkthrough.dashboardUrl).toContain("twilio.com")
    expect(walkthrough.resourceName).toBe("+15551234567")
  })

  it("purchases a local number in create mode", async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ sid: accountSid, status: "active" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          available_phone_numbers: [{ phone_number: "+14155550100" }],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          sid: "PNbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          phone_number: "+14155550100",
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          sid: "SKbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          secret: "secret-2",
        }),
      }) as unknown as typeof fetch

    const adapter = new TwilioAdapter()
    const secrets = await adapter.provision(
      {
        enabled: true,
        mode: "create",
        accountSid,
        areaCode: "415",
        countryCode: "US",
        friendlyName: "bootstrap-cli",
      },
      "auth-token",
    )
    expect(secrets.phoneNumber).toBe("+14155550100")
    expect(secrets.phoneNumberSid).toBe("PNbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb")
  })
})

describe("Telnyx validate inject walkthrough", () => {
  it("skips SMS when no test recipient is set", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ data: { id: "profile_1", name: "bootstrap-cli" } }),
    }) as unknown as typeof fetch

    const adapter = new TelnyxAdapter()
    const result = await adapter.validate(
      {
        apiKey: "KEY_test",
        phoneNumber: "+15551234567",
        phoneNumberId: "number_1",
        messagingProfileId: "profile_1",
      },
      {
        enabled: true,
        mode: "existing",
        phoneNumber: "+15551234567",
        countryCode: "US",
        messagingProfileName: "bootstrap-cli",
      },
    )
    expect(result.success).toBe(true)
    expect(result.details).toContain("Skipped")
  })

  it("provisions an existing number, injects helpers, and walks through", async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          data: [{ id: "profile_1", name: "bootstrap-cli" }],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          data: [{
            id: "number_1",
            phone_number: "+15551234567",
            messaging_profile_id: "profile_1",
          }],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ data: { id: "msg_1" } }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          data: {
            id: "number_1",
            phone_number: "+15551234567",
            messaging_profile_id: "profile_1",
          },
        }),
      }) as unknown as typeof fetch

    const adapter = new TelnyxAdapter()
    const config = {
      enabled: true,
      mode: "existing" as const,
      phoneNumber: "+15551234567",
      countryCode: "US",
      messagingProfileName: "bootstrap-cli",
      testPhone: "+15557654321",
    }

    const secrets = await adapter.provision(config, "KEY_test")
    expect(secrets.messagingProfileId).toBe("profile_1")
    expect(secrets.phoneNumber).toBe("+15551234567")

    const dir = mkdtempSync(join(tmpdir(), "bootstrap-telnyx-"))
    await adapter.injectCode(dir, secrets, config)
    expect(readFileSync(join(dir, "lib/telnyx.ts"), "utf8")).toContain("Telnyx")
    expect(readFileSync(join(dir, ".env.local"), "utf8")).toContain("TELNYX_API_KEY")

    const validation = await adapter.validate(secrets, config)
    expect(validation.success).toBe(true)
    expect(validation.details).toContain("Queued test SMS")

    const walkthrough = await adapter.getWalkthroughData(secrets, config)
    expect(walkthrough.dashboardUrl).toContain("telnyx.com")
    expect(walkthrough.resourceName).toBe("+15551234567")
  })

  it("orders a number in create mode when no profile exists", async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ data: [] }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          data: { id: "profile_new", name: "bootstrap-cli" },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          data: [{ phone_number: "+14155550123" }],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          data: {
            id: "order_1",
            phone_numbers: [{ phone_number: "+14155550123", id: "number_new" }],
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          data: [{
            id: "number_new",
            phone_number: "+14155550123",
            messaging_profile_id: "profile_new",
          }],
        }),
      }) as unknown as typeof fetch

    const adapter = new TelnyxAdapter()
    const secrets = await adapter.provision(
      {
        enabled: true,
        mode: "create",
        areaCode: "415",
        countryCode: "US",
        messagingProfileName: "bootstrap-cli",
      },
      "KEY_test",
    )
    expect(secrets.phoneNumber).toBe("+14155550123")
    expect(secrets.messagingProfileId).toBe("profile_new")
  })
})

describe("Brevo domain onboarding", () => {
  it("formats DNS records for copy/paste", async () => {
    const { formatBrevoDnsInstructions } = await import("../src/adapters/brevo.adapter.js")
    const text = formatBrevoDnsInstructions("example.com", [
      {
        type: "TXT",
        hostName: "",
        value: "brevo-code:abc123",
        status: false,
      },
      {
        type: "TXT",
        hostName: "mail._domainkey.",
        value: "k=rsa;p=TESTKEY",
        status: false,
      },
    ])
    expect(text).toContain("Brevo DNS records for example.com")
    expect(text).toContain("Type:  TXT")
    expect(text).toContain("Host:  @")
    expect(text).toContain("Value: brevo-code:abc123")
    expect(text).toContain("TXT\t@\tbrevo-code:abc123")
    expect(text).toContain("Host:  mail._domainkey")
    expect(text).toContain("TXT\tmail._domainkey\tk=rsa;p=TESTKEY")
  })

  it("distinguishes Brevo authorized-IP 401s from invalid API keys", async () => {
    const {
      BREVO_AUTHORIZED_IPS_URL,
      extractBrevoBlockedIp,
      isBrevoUnrecognizedIpError,
      rewriteBrevoAuthError,
    } = await import("../src/adapters/brevo.adapter.js")
    const { HttpError } = await import("../src/engine/http.js")

    const ipError = new HttpError(
      401,
      JSON.stringify({
        message: "We have detected you are using an unrecognised IP address 97.115.195.209. If you performed this action make sure to add the new IP address in this link: https://app.brevo.com/security/auth",
      }),
      "https://api.brevo.com/v3/senders/domains",
    )
    expect(isBrevoUnrecognizedIpError(ipError)).toBe(true)
    expect(extractBrevoBlockedIp(ipError)).toBe("97.115.195.209")
    const rewritten = rewriteBrevoAuthError(ipError)
    expect(rewritten.message).toContain("blocking this machine's IP")
    expect(rewritten.message).toContain("97.115.195.209")
    expect(rewritten.message).toContain(BREVO_AUTHORIZED_IPS_URL)
    expect(rewritten.message).not.toMatch(/invalid or revoked/i)

    const keyError = new HttpError(
      401,
      JSON.stringify({ message: "Key not found" }),
      "https://api.brevo.com/v3/senders/domains",
    )
    expect(isBrevoUnrecognizedIpError(keyError)).toBe(false)
    expect(rewriteBrevoAuthError(keyError).message).toMatch(/invalid or revoked/i)
  })

  it("surfaces authorized-IP blocks instead of blaming the API key", async () => {
    globalThis.fetch = vi.fn(async () => ({
      ok: false,
      status: 401,
      text: async () => JSON.stringify({
        message: "We have detected you are using an unrecognised IP address 97.115.195.209. If you performed this action make sure to add the new IP address in this link: https://app.brevo.com/security/auth",
      }),
    })) as unknown as typeof fetch

    const { BrevoAdapter } = await import("../src/adapters/brevo.adapter.js")
    const adapter = new BrevoAdapter()
    await expect(
      adapter.provision(
        {
          enabled: true,
          mode: "create",
          domain: "example.com",
          fromName: "Example",
          applyDnsViaCloudflare: false,
          brandedSubdomain: "",
        },
        "xkeysib-test",
      ),
    ).rejects.toThrow(/blocking this machine's IP|Authorised IPs/)
  })

  it("reuses an authenticated Brevo domain without DNS prompts", async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? "GET").toUpperCase()

      if (url.endsWith("/senders/domains") && method === "GET") {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            domains: [{
              id: 42,
              domain_name: "example.com",
              authenticated: true,
              verified: true,
            }],
          }),
        }
      }

      if (url.includes("/senders/domains/example.com") && method === "GET") {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            domain: "example.com",
            verified: true,
            authenticated: true,
            dns_records: {
              brevo_code: {
                type: "TXT",
                host_name: "",
                value: "brevo-code:abc",
                status: true,
              },
            },
          }),
        }
      }

      if (url.includes("/v3/senders?") && method === "GET") {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            senders: [{
              id: 9,
              email: "hello@example.com",
              name: "Example",
              active: true,
            }],
          }),
        }
      }

      throw new Error(`Unexpected ${method} ${url}`)
    }) as unknown as typeof fetch

    const { BrevoAdapter } = await import("../src/adapters/brevo.adapter.js")
    const adapter = new BrevoAdapter()
    const secrets = await adapter.provision(
      {
        enabled: true,
        mode: "existing",
        domain: "example.com",
        fromEmail: "hello@example.com",
        fromName: "Example",
        applyDnsViaCloudflare: false,
        brandedSubdomain: "",
      },
      "xkeysib-test",
    )

    expect(secrets.domainName).toBe("example.com")
    expect(secrets.authenticated).toBe(true)
    expect(secrets.senderId).toBe("9")
    expect(secrets.dnsAppliedViaCloudflare).toBe(false)
  })

  it("extracts DNS records when status is numeric", () => {
    const records = extractBrevoDnsRecords({
      domain: "example.com",
      dns_records: {
        brevo_code: {
          type: "TXT",
          host_name: null,
          value: "brevo-code:abc",
          status: 1,
        },
        dkim_record: {
          type: "TXT",
          host_name: "mail._domainkey.",
          value: "k=rsa;p=TEST",
          status: 0,
        },
      },
    })
    expect(records).toHaveLength(2)
    expect(records[0]?.hostName).toBe("@")
    expect(records[0]?.status).toBe(true)
  })

  it("skips null DNS record slots from Brevo", () => {
    const records = extractBrevoDnsRecords({
      domain: "example.com",
      dns_records: {
        brevo_code: {
          type: "TXT",
          host_name: "",
          value: "brevo-code:abc",
          status: true,
        },
        dkim_record: null,
        dmarc_record: {
          type: "TXT",
          host_name: "_dmarc",
          value: "v=DMARC1; p=none",
          status: true,
        },
      },
    })
    expect(records).toHaveLength(2)
    expect(records.map((record) => record.value)).toEqual([
      "brevo-code:abc",
      "v=DMARC1; p=none",
    ])
  })

  it("extracts CNAME DKIM records from dkim1Record and dkim2Record", () => {
    const records = extractBrevoDnsRecords({
      domain: "example.com",
      dns_records: {
        dkim_record: null,
        dkim1Record: {
          type: "CNAME",
          host_name: "brevo1._domainkey",
          value: "b1.example-com.dkim.brevo.com",
          status: false,
        },
        dkim2Record: {
          type: "CNAME",
          host_name: "brevo2._domainkey",
          value: "b2.example-com.dkim.brevo.com",
          status: false,
        },
        brevo_code: {
          type: "TXT",
          host_name: "@",
          value: "brevo-code:abc",
          status: true,
        },
        dmarc_record: {
          type: "TXT",
          host_name: "_dmarc",
          value: "v=DMARC1; p=none; rua=mailto:rua@dmarc.brevo.com",
          status: true,
        },
      },
    })
    expect(records.map((record) => `${record.type} ${record.hostName}`).sort()).toEqual([
      "CNAME brevo1._domainkey",
      "CNAME brevo2._domainkey",
      "TXT @",
      "TXT _dmarc",
    ].sort())
  })

  it("builds branded subdomain CNAMEs from the documented Brevo pattern", async () => {
    const { buildBrevoBrandingRecords, resolveBrandedSubdomain } = await import(
      "../src/adapters/brevo.adapter.js"
    )
    expect(resolveBrandedSubdomain({ fromEmail: "hello@example.com" })).toBe("hello")
    expect(resolveBrandedSubdomain({ brandedSubdomain: "" })).toBeUndefined()
    expect(resolveBrandedSubdomain({ brandedSubdomain: "mail" })).toBe("mail")
    expect(buildBrevoBrandingRecords("example.com", "hello")).toEqual([
      {
        type: "CNAME",
        hostName: "hello",
        value: "hello-example-com.brand.brevosend.com",
        status: false,
      },
      {
        type: "CNAME",
        hostName: "r.hello",
        value: "hello-example-com.r.brand.brevosend.com",
        status: false,
      },
      {
        type: "CNAME",
        hostName: "img.hello",
        value: "hello-example-com.img.brand.brevosend.com",
        status: false,
      },
    ])
  })

  it("provisions a domain, writes DNS config, and validates pending auth", async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ domains: [] }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          id: 99,
          domain_name: "example.com",
          message: "Domain created",
          dns_records: {
            brevo_code: {
              type: "TXT",
              host_name: "",
              value: "brevo-code:abc",
              status: false,
            },
            dkim_record: {
              type: "TXT",
              host_name: "mail._domainkey.",
              value: "k=rsa;p=TEST",
              status: false,
            },
            dmarc_record: {
              type: "TXT",
              host_name: "_dmarc.",
              value: "v=DMARC1; p=none",
              status: false,
            },
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          domain: "example.com",
          verified: false,
          authenticated: false,
          dns_records: {
            brevo_code: {
              type: "TXT",
              host_name: "",
              value: "brevo-code:abc",
              status: false,
            },
            dkim_record: {
              type: "TXT",
              host_name: "mail._domainkey.",
              value: "k=rsa;p=TEST",
              status: false,
            },
            dmarc_record: {
              type: "TXT",
              host_name: "_dmarc.",
              value: "v=DMARC1; p=none",
              status: false,
            },
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 400,
        text: async () => JSON.stringify({ message: "Domain is not valid" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ senders: [] }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        text: async () => JSON.stringify({ id: 7, email: "hello@example.com" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          domain: "example.com",
          verified: false,
          authenticated: false,
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          domain: "example.com",
          verified: true,
          authenticated: true,
          dns_records: {
            brevo_code: {
              type: "TXT",
              host_name: "",
              value: "brevo-code:abc",
              status: true,
            },
          },
        }),
      }) as unknown as typeof fetch

    const { BrevoAdapter } = await import("../src/adapters/brevo.adapter.js")
    const adapter = new BrevoAdapter()
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined)
    const config = {
      enabled: true,
      mode: "create" as const,
      domain: "example.com",
      fromEmail: "hello@example.com",
      fromName: "Bootstrap",
      testEmail: "you@example.com",
      attemptAuthenticate: false,
      applyDnsViaCloudflare: false,
      brandedSubdomain: "",
    }

    const secrets = await adapter.provision(config, "xkeysib-test")
    expect(secrets.domainName).toBe("example.com")
    expect(secrets.dnsRecords.length).toBeGreaterThan(0)
    expect(secrets.senderId).toBe("7")
    expect(logSpy.mock.calls.some((call) => String(call[0]).includes("Brevo DNS records"))).toBe(true)

    const dir = mkdtempSync(join(tmpdir(), "bootstrap-brevo-"))
    await adapter.injectCode(dir, secrets, config)

    const env = readFileSync(join(dir, ".env.local"), "utf8")
    expect(env).toContain("BREVO_API_KEY=")
    expect(env).toContain("BREVO_DOMAIN=example.com")
    expect(readFileSync(join(dir, "lib/brevo.ts"), "utf8")).toContain("BrevoClient")
    expect(readFileSync(join(dir, "config/brevo-domain.json"), "utf8")).toContain("dnsRecords")
    expect(readFileSync(join(dir, "lib/brevo-dns.md"), "utf8")).toContain("brevo-code")

    const validation = await adapter.validate(secrets, config)
    expect(validation.success).toBe(true)
    expect(validation.details).toMatch(/authentication pending|pending DNS/i)

    const walkthrough = await adapter.getWalkthroughData(secrets, config)
    expect(walkthrough.resourceName).toBe("example.com")
    expect(walkthrough.liveStatus.authenticated).toBe(true)
  })

  it("applies pending Brevo DNS through Cloudflare instead of printing records", async () => {
    const dnsRecords = {
      brevo_code: {
        type: "TXT",
        host_name: "",
        value: "brevo-code:abc",
        status: false,
      },
      dkim_record: {
        type: "TXT",
        host_name: "mail._domainkey.",
        value: "k=rsa;p=TEST",
        status: false,
      },
      dmarc_record: {
        type: "TXT",
        host_name: "_dmarc.",
        value: "v=DMARC1; p=none",
        status: false,
      },
    }
    const createdNames: string[] = []
    let authenticateCalls = 0

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? "GET").toUpperCase()

      if (url.startsWith("https://api.brevo.com/v3/senders/domains") && method === "GET") {
        if (url.endsWith("/senders/domains")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ domains: [] }),
          }
        }
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            domain: "example.com",
            verified: authenticateCalls > 1,
            authenticated: authenticateCalls > 1,
            dns_records: dnsRecords,
          }),
        }
      }

      if (url.endsWith("/senders/domains") && method === "POST") {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            id: 99,
            domain_name: "example.com",
            dns_records: dnsRecords,
          }),
        }
      }

      if (url.endsWith("/authenticate") && method === "PUT") {
        authenticateCalls += 1
        if (authenticateCalls === 1) {
          return {
            ok: false,
            status: 400,
            text: async () => JSON.stringify({ message: "Domain is not valid" }),
          }
        }
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ message: "Domain authenticated" }),
        }
      }

      if (url.includes("api.cloudflare.com") && url.includes("/user/tokens/verify")) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            success: true,
            result: { id: "tok", status: "active" },
          }),
        }
      }

      if (url.includes("api.cloudflare.com/client/v4/zones?") && method === "GET") {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            success: true,
            result: [{ id: "zone1", name: "example.com" }],
          }),
        }
      }

      if (url.includes("/dns_records") && method === "GET") {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ success: true, result: [] }),
        }
      }

      if (url.includes("/dns_records") && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { name?: string }
        createdNames.push(body.name ?? "")
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            success: true,
            result: {
              id: `rec-${createdNames.length}`,
              type: "TXT",
              name: body.name ?? "example.com",
              content: "ok",
            },
          }),
        }
      }

      if (url.includes("/senders") && method === "GET") {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ senders: [] }),
        }
      }

      if (url.endsWith("/senders") && method === "POST") {
        return {
          ok: true,
          status: 201,
          text: async () => JSON.stringify({ id: 7, email: "hello@example.com" }),
        }
      }

      throw new Error(`Unexpected ${method} ${url}`)
    }) as unknown as typeof fetch

    const { BrevoAdapter } = await import("../src/adapters/brevo.adapter.js")
    const adapter = new BrevoAdapter()
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined)
    const secrets = await adapter.provision(
      {
        enabled: true,
        mode: "create",
        domain: "example.com",
        fromEmail: "hello@example.com",
        fromName: "Bootstrap",
        cloudflareApiToken: "cf-test-token",
        applyDnsViaCloudflare: true,
        brandedSubdomain: "",
      },
      "xkeysib-test",
    )

    expect(secrets.dnsAppliedViaCloudflare).toBe(true)
    expect(secrets.authenticated).toBe(true)
    expect(createdNames.sort()).toEqual([
      "example.com",
      "mail._domainkey.example.com",
      "_dmarc.example.com",
    ].sort())
    expect(logSpy.mock.calls.some((call) => String(call[0]).includes("Brevo DNS records"))).toBe(false)

    const dir = mkdtempSync(join(tmpdir(), "bootstrap-brevo-cf-"))
    await adapter.injectCode(dir, secrets, {
      enabled: true,
      mode: "create",
      domain: "example.com",
      fromName: "Bootstrap",
      applyDnsViaCloudflare: true,
    })
    expect(readFileSync(join(dir, "lib/brevo-dns.md"), "utf8")).toContain("Cloudflare API")
  })

  it("reuses an existing Brevo domain and sender instead of failing on duplicates", async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          domains: [{ id: 99, domain_name: "example.com", verified: true, authenticated: false }],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          domain: "example.com",
          verified: true,
          authenticated: false,
          dns_records: {
            brevo_code: {
              type: "TXT",
              host_name: "",
              value: "brevo-code:abc",
              status: true,
            },
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          domain: "example.com",
          verified: true,
          authenticated: false,
          dns_records: {
            brevo_code: {
              type: "TXT",
              host_name: "",
              value: "brevo-code:abc",
              status: true,
            },
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ message: "Domain authenticated" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          domain: "example.com",
          verified: true,
          authenticated: true,
          dns_records: {
            brevo_code: {
              type: "TXT",
              host_name: "",
              value: "brevo-code:abc",
              status: true,
            },
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          senders: [{ id: 12, email: "hello@example.com", name: "Example", active: true }],
        }),
      }) as unknown as typeof fetch

    const { BrevoAdapter } = await import("../src/adapters/brevo.adapter.js")
    const adapter = new BrevoAdapter()
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined)
    const secrets = await adapter.provision(
      {
        enabled: true,
        mode: "create",
        domain: "example.com",
        fromEmail: "hello@example.com",
        fromName: "Example",
        attemptAuthenticate: false,
        applyDnsViaCloudflare: true,
        brandedSubdomain: "",
      },
      "xkeysib-test",
    )

    expect(secrets.domainId).toBe("99")
    expect(secrets.domainName).toBe("example.com")
    expect(secrets.senderId).toBe("12")
    expect(secrets.fromEmail).toBe("hello@example.com")
    expect(secrets.authenticated).toBe(true)
    expect(secrets.dnsRecords.length).toBeGreaterThan(0)
    expect(secrets.dnsRecords[0]?.value).toContain("brevo-code")
    expect(logSpy.mock.calls.some((call) => String(call[0]).includes("Brevo DNS records"))).toBe(false)
  })

  it("prints DNS instructions when Cloudflare has no matching zone", async () => {
    const dnsRecords = {
      brevo_code: {
        type: "TXT",
        host_name: "",
        value: "brevo-code:abc",
        status: false,
      },
    }

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? "GET").toUpperCase()
      if (url.includes("api.cloudflare.com")) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            success: true,
            result: url.includes("/user/tokens/verify") ? { status: "active" } : [],
          }),
        }
      }
      if (url.endsWith("/authenticate") && method === "PUT") {
        return {
          ok: false,
          status: 400,
          text: async () => JSON.stringify({ message: "Domain is not valid" }),
        }
      }
      if (url.includes("/senders/domains") && method === "GET") {
        if (url.endsWith("/senders/domains")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ domains: [] }),
          }
        }
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            domain: "example.com",
            verified: false,
            authenticated: false,
            dns_records: dnsRecords,
          }),
        }
      }
      if (url.endsWith("/senders/domains") && method === "POST") {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            id: 1,
            domain_name: "example.com",
            dns_records: dnsRecords,
          }),
        }
      }
      if (url.includes("/senders")) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ senders: [] }),
        }
      }
      throw new Error(`Unexpected ${method} ${url}`)
    }) as unknown as typeof fetch

    const { BrevoAdapter } = await import("../src/adapters/brevo.adapter.js")
    const adapter = new BrevoAdapter()
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined)
    const secrets = await adapter.provision(
      {
        enabled: true,
        mode: "create",
        domain: "example.com",
        fromName: "Bootstrap",
        cloudflareApiToken: "cf-test-token",
        applyDnsViaCloudflare: true,
        brandedSubdomain: "",
      },
      "xkeysib-test",
    )

    expect(secrets.dnsAppliedViaCloudflare).toBeFalsy()
    expect(secrets.authenticated).toBe(false)
    expect(logSpy.mock.calls.some((call) => String(call[0]).includes("Brevo DNS records"))).toBe(true)
  })
})

describe("Better Stack validate inject walkthrough", () => {
  it("pings the monitor URL and writes metadata", async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            data: {
              id: "mon_1",
              attributes: { status: "up", url: "https://example.com/health" },
            },
          }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => "ok",
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 202,
        text: async () => "",
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            data: {
              id: "mon_1",
              attributes: { status: "up", url: "https://example.com/health" },
            },
          }),
      }) as unknown as typeof fetch

    const adapter = new BetterStackAdapter()
    const secrets = {
      monitorId: "mon_1",
      monitorUrl: "https://example.com/health",
      monitorName: "Health",
      apiToken: "bs_token",
      sourceId: "src_1",
      sourceToken: "source_token",
      ingestingHost: "s1.us-west.betterstackdata.com",
      applicationId: "app_1",
      applicationToken: "app_token",
      jsTagToken: "js_tag_1",
      errorsIngestingHost: "e1.us-west.betterstackdata.com",
    }
    const config = {
      enabled: true,
      monitorUrl: "https://example.com/health",
      monitorName: "Health",
      checkFrequency: 180,
      dataRegion: "us_west" as const,
    }

    const validation = await adapter.validate(secrets, config)
    expect(validation.success).toBe(true)
    expect(validation.details).toContain("Ping 200")
    expect(validation.details).toContain("telemetry ingest accepted")

    const dir = mkdtempSync(join(tmpdir(), "bootstrap-bs-"))
    mkdirSync(join(dir, "app"), { recursive: true })
    writeFileSync(
      join(dir, "next.config.ts"),
      "const nextConfig = {}\nexport default nextConfig\n",
      "utf8",
    )
    writeFileSync(
      join(dir, "app/layout.tsx"),
      `export default function RootLayout({ children }: { children: React.ReactNode }) {
  return <html><body>{children}</body></html>
}
`,
      "utf8",
    )
    await adapter.injectCode(dir, secrets, config)
    expect(readFileSync(join(dir, "lib/betterstack.ts"), "utf8")).toContain("betterStackMonitor")
    expect(readFileSync(join(dir, "next.config.ts"), "utf8")).toContain("withBetterStack")
    expect(readFileSync(join(dir, "components/betterstack-rum.tsx"), "utf8")).toContain("BetterStackRum")
    expect(readFileSync(join(dir, "app/betterstack/logs/route.ts"), "utf8")).toContain("@logtail/next/proxy")
    expect(readFileSync(join(dir, "app/layout.tsx"), "utf8")).toContain("BetterStackWebVitals")

    const walkthrough = await adapter.getWalkthroughData(secrets, config)
    expect(walkthrough.liveStatus.status).toBe("up")
  })

  it("wraps CommonJS next.config.js module.exports with withBetterStack", async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            data: {
              id: "mon_1",
              attributes: { status: "up", url: "https://example.com/health" },
            },
          }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => "",
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 202,
        text: async () => "",
      }) as unknown as typeof fetch

    const adapter = new BetterStackAdapter()
    const secrets = {
      monitorId: "mon_1",
      monitorUrl: "https://example.com/health",
      monitorName: "Health",
      apiToken: "bs_token",
      sourceId: "src_1",
      sourceToken: "source_token",
      ingestingHost: "s1.us-west.betterstackdata.com",
      applicationId: "app_1",
      applicationToken: "app_token",
      jsTagToken: "js_tag_1",
      errorsIngestingHost: "e1.us-west.betterstackdata.com",
    }
    const config = {
      enabled: true,
      monitorUrl: "https://example.com/health",
      monitorName: "Health",
      checkFrequency: 180,
      dataRegion: "us_west" as const,
    }

    const dir = mkdtempSync(join(tmpdir(), "bootstrap-bs-cjs-"))
    mkdirSync(join(dir, "app"), { recursive: true })
    writeFileSync(
      join(dir, "next.config.js"),
      `/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: false,
}

module.exports = nextConfig
`,
      "utf8",
    )
    writeFileSync(
      join(dir, "app/layout.tsx"),
      `export default function RootLayout({ children }: { children: React.ReactNode }) {
  return <html><body>{children}</body></html>
}
`,
      "utf8",
    )

    await adapter.injectCode(dir, secrets, config)
    const nextConfig = readFileSync(join(dir, "next.config.js"), "utf8")
    expect(nextConfig).toContain("withBetterStack(nextConfig)")
    expect(nextConfig).toMatch(/require\(["']@logtail\/next["']\)/)
    expect(nextConfig).not.toMatch(/import\s*\{[^}]*withBetterStack/)
  })

  it("passes validation when the site ping fails but the monitor exists", async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            data: {
              id: "4809807",
              attributes: { status: "pending", url: "https://example.com/health" },
            },
          }),
      })
      .mockRejectedValueOnce(new TypeError("fetch failed")) as unknown as typeof fetch

    const adapter = new BetterStackAdapter()
    const result = await adapter.validate(
      {
        monitorId: "4809807",
        monitorUrl: "https://example.com/health",
        monitorName: "Production health",
        apiToken: "bs_token",
        sourceId: "",
        sourceToken: "",
        ingestingHost: "",
        applicationId: "",
        applicationToken: "",
        jsTagToken: "",
        errorsIngestingHost: "",
      },
      {
        enabled: true,
        monitorUrl: "https://example.com/health",
        monitorName: "Production health",
        checkFrequency: 180,
        dataRegion: "germany",
      },
    )

    expect(result.success).toBe(true)
    expect(result.details).toMatch(/Site ping failed/)
    expect(result.details).toContain("4809807")
  })
})

describe("Turso validate inject walkthrough", () => {
  it("verifies database via API and writes client helper", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({ Database: { Name: "my-app-db" } }),
    }) as unknown as typeof fetch

    const adapter = new TursoAdapter()
    const secrets = {
      databaseName: "my-app-db",
      orgSlug: "acme",
      databaseUrl: "libsql://my-app-db-acme.turso.io",
      authToken: "jwt",
      apiToken: "turso_token",
    }
    const config = {
      enabled: true,
      orgSlug: "acme",
      databaseName: "my-app-db",
      group: "default",
      location: "aws-us-east-1",
    }

    const validation = await adapter.validate(secrets, config)
    expect(validation.success).toBe(true)

    const dir = mkdtempSync(join(tmpdir(), "bootstrap-turso-"))
    await adapter.injectCode(dir, secrets, config)
    expect(readFileSync(join(dir, "lib/turso.ts"), "utf8")).toContain("createClient")

    const walkthrough = await adapter.getWalkthroughData(secrets, config)
    expect(walkthrough.resourceName).toBe("my-app-db")
  })
})

function jsonFetchResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => typeof body === "string" ? body : JSON.stringify(body),
  } as Response
}

describe("Grafana Cloud OpenTelemetry adapter", () => {
  const config = {
    enabled: true,
    mode: "existing" as const,
    orgSlug: "acme",
    stackSlug: "web",
    serviceName: "next-app",
    serviceNamespace: "web",
    deploymentEnvironment: "development" as const,
    exportLogs: true,
    exportMetrics: true,
    captureConsoleLogs: true,
    region: "us",
  }

  it("provisions OTLP credentials from an existing stack", async () => {
    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url.includes("/orgs/acme/instances")) {
        return jsonFetchResponse(200, {
          items: [{
            id: 7303,
            slug: "web",
            url: "https://web.grafana.net",
            orgSlug: "acme",
            regionSlug: "us",
            hmInstancePromId: 715391,
          }],
        })
      }
      if (url.includes("/instances/web/connections")) {
        return jsonFetchResponse(200, {
          otlpHttpUrl: "https://otlp-gateway-prod-us-east-0.grafana.net",
        })
      }
      if (url.includes("/accesspolicies")) {
        return jsonFetchResponse(200, { id: "policy-1", name: "bootstrap-next-app" })
      }
      if (url.includes("/tokens")) {
        return jsonFetchResponse(200, { token: "glc_test_token" })
      }
      throw new Error(`Unexpected Grafana URL ${url}`)
    }) as unknown as typeof fetch

    const secrets = await new GrafanaAdapter().provision(config, "cloud-token")
    expect(secrets.otlpEndpoint).toBe(
      "https://otlp-gateway-prod-us-east-0.grafana.net/otlp",
    )
    expect(secrets.instanceId).toBe("715391")
    expect(secrets.otlpHeaders).toContain("Authorization=")
    expect(secrets.stackUrl).toBe("https://web.grafana.net")
  })

  it("reuses an access policy when create returns 409", async () => {
    globalThis.fetch = vi.fn(async (input, init) => {
      const url = String(input)
      const method = (init as RequestInit | undefined)?.method ?? "GET"
      if (url.includes("/orgs/acme/instances")) {
        return jsonFetchResponse(200, {
          items: [{
            id: 7303,
            slug: "web",
            url: "https://web.grafana.net",
            orgSlug: "acme",
            regionSlug: "us",
            hmInstancePromId: 715391,
          }],
        })
      }
      if (url.includes("/connections")) {
        return jsonFetchResponse(200, {
          otlpHttpUrl: "https://otlp-gateway-prod-us-east-0.grafana.net/otlp",
        })
      }
      if (url.includes("/accesspolicies") && method === "POST") {
        return jsonFetchResponse(409, { message: "conflict" })
      }
      if (url.includes("/accesspolicies")) {
        return jsonFetchResponse(200, {
          items: [{ id: "policy-existing", name: "bootstrap-next-app" }],
        })
      }
      if (url.includes("/tokens")) {
        return jsonFetchResponse(200, { token: "glc_reused" })
      }
      throw new Error(`Unexpected Grafana URL ${url}`)
    }) as unknown as typeof fetch

    const secrets = await new GrafanaAdapter().provision(config, "cloud-token")
    expect(secrets.otlpHeaders.startsWith("Authorization=")).toBe(true)
  })

  it("validates via OTLP JSON and writes the shared otel module", async () => {
    globalThis.fetch = vi.fn(async () => jsonFetchResponse(200, "")) as unknown as typeof fetch
    const adapter = new GrafanaAdapter()
    const secrets = {
      orgSlug: "acme",
      stackSlug: "web",
      stackId: "7303",
      stackUrl: "https://web.grafana.net",
      regionSlug: "us",
      instanceId: "715391",
      otlpEndpoint: "https://otlp-gateway-prod-us-east-0.grafana.net/otlp",
      otlpHeaders: "Authorization=Basic%20abc",
      serviceName: "next-app",
    }

    const validation = await adapter.validate(secrets, config)
    expect(validation.success).toBe(true)
    expect(String(vi.mocked(globalThis.fetch).mock.calls[0]?.[0])).toContain("/v1/traces")
    expect(vi.mocked(globalThis.fetch).mock.calls.map((call) => String(call[0])).join(" "))
      .toContain("/v1/logs")
    expect(vi.mocked(globalThis.fetch).mock.calls.map((call) => String(call[0])).join(" "))
      .toContain("/v1/metrics")

    const dir = mkdtempSync(join(tmpdir(), "bootstrap-grafana-"))
    mkdirSync(join(dir, "app"), { recursive: true })
    await adapter.injectCode(dir, secrets, config)
    const otel = readFileSync(join(dir, "lib/otel.ts"), "utf8")
    expect(otel).toContain("registerOTelFromEnv")
    expect(otel).toContain("@vercel/otel")
    expect(otel).toContain("OTLPLogExporter")
    expect(otel).toContain("OTLPMetricExporter")
    const envFile = readFileSync(join(dir, ".env.local"), "utf8")
    expect(envFile).toContain("GRAFANA_OTLP_ENDPOINT=")
    expect(envFile).toContain("OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf")

    const walkthrough = await adapter.getWalkthroughData(secrets, config)
    expect(walkthrough.dashboardUrl).toContain("/explore")
  })

  it("creates a stack when mode is create", async () => {
    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input)
      if (url === "https://grafana.com/api/instances") {
        return jsonFetchResponse(200, {
          id: 99,
          slug: "web",
          url: "https://web.grafana.net",
          orgSlug: "acme",
          regionSlug: "us",
          hmInstancePromId: 1,
        })
      }
      if (url.includes("/connections")) {
        return jsonFetchResponse(200, {
          otlpHttpUrl: "https://otlp-gateway.example.net",
        })
      }
      if (url.includes("/accesspolicies")) {
        return jsonFetchResponse(200, { id: "policy-1", name: "bootstrap-next-app" })
      }
      if (url.includes("/tokens")) {
        return jsonFetchResponse(200, { token: "glc_created" })
      }
      throw new Error(`Unexpected Grafana URL ${url}`)
    }) as unknown as typeof fetch

    const secrets = await new GrafanaAdapter().provision(
      { ...config, mode: "create" },
      "cloud-token",
    )
    expect(secrets.stackId).toBe("99")
  })

  it("fails when the stack slug is missing", async () => {
    globalThis.fetch = vi.fn(async () => jsonFetchResponse(200, {
      items: [{ id: 1, slug: "other", hmInstancePromId: 2 }],
    })) as unknown as typeof fetch

    await expect(new GrafanaAdapter().provision(config, "cloud-token"))
      .rejects.toThrow(/was not found/)
  })

  it("returns a failed validation when OTLP ingest rejects the span", async () => {
    globalThis.fetch = vi.fn(async () => jsonFetchResponse(401, "unauthorized")) as unknown as typeof fetch
    const result = await new GrafanaAdapter().validate({
      orgSlug: "acme",
      stackSlug: "web",
      stackId: "1",
      stackUrl: "https://web.grafana.net",
      regionSlug: "us",
      instanceId: "1",
      otlpEndpoint: "https://otlp.example/otlp",
      otlpHeaders: "Authorization=Basic%20abc",
      serviceName: "next-app",
    }, config)
    expect(result.success).toBe(false)
    expect(result.details).toContain("401")
  })

  it("returns a failed validation when OTLP ingest throws", async () => {
    globalThis.fetch = vi.fn(async () => {
      throw new Error("network down")
    }) as unknown as typeof fetch
    const result = await new GrafanaAdapter().validate({
      orgSlug: "acme",
      stackSlug: "web",
      stackId: "1",
      stackUrl: "https://web.grafana.net",
      regionSlug: "us",
      instanceId: "1",
      otlpEndpoint: "https://otlp.example/otlp",
      otlpHeaders: "Authorization=Basic%20abc",
      serviceName: "next-app",
    }, config)
    expect(result.success).toBe(false)
    expect(result.details).toBe("network down")
  })
})

describe("New Relic OpenTelemetry adapter", () => {
  const config = {
    enabled: true,
    mode: "create" as const,
    accountId: 123456,
    region: "us" as const,
    serviceName: "next-app",
    serviceNamespace: "default",
    deploymentEnvironment: "development" as const,
    exportLogs: true,
    exportMetrics: true,
    captureConsoleLogs: true,
  }

  it("creates an ingest license key through NerdGraph", async () => {
    globalThis.fetch = vi.fn(async () => jsonFetchResponse(200, {
      data: {
        apiAccessCreateKeys: {
          createdKeys: [{ id: "key-1", key: "NRAL_test", name: "bootstrap-cli-next-app" }],
          errors: [],
        },
      },
    })) as unknown as typeof fetch

    const secrets = await new NewRelicAdapter().provision(config, "NRAK-user")
    expect(secrets.licenseKey).toBe("NRAL_test")
    expect(secrets.otlpEndpoint).toBe("https://otlp.nr-data.net")
    expect(secrets.otlpHeaders).toContain("api-key=")
  })

  it("uses the master token as the ingest key in existing mode", async () => {
    const secrets = await new NewRelicAdapter().provision(
      { ...config, mode: "existing" },
      "NRAL_existing",
    )
    expect(secrets.licenseKey).toBe("NRAL_existing")
    expect(secrets.otlpEndpoint).toBe("https://otlp.nr-data.net")
  })

  it("validates via OTLP JSON and writes env vars", async () => {
    globalThis.fetch = vi.fn(async () => jsonFetchResponse(200, "")) as unknown as typeof fetch
    const adapter = new NewRelicAdapter()
    const secrets = {
      accountId: 123456,
      region: "us" as const,
      licenseKey: "NRAL_test",
      otlpEndpoint: "https://otlp.nr-data.net",
      otlpHeaders: "api-key=NRAL_test",
      serviceName: "next-app",
      ingestKeyId: "key-1",
    }

    const validation = await adapter.validate(secrets, config)
    expect(validation.success).toBe(true)

    const dir = mkdtempSync(join(tmpdir(), "bootstrap-newrelic-"))
    mkdirSync(join(dir, "app"), { recursive: true })
    await adapter.injectCode(dir, secrets, config)
    expect(readFileSync(join(dir, "lib/otel.ts"), "utf8")).toContain("FanoutSpanExporter")
    expect(readFileSync(join(dir, "lib/otel.ts"), "utf8")).toContain("OTLPLogExporter")
    expect(readFileSync(join(dir, ".env.local"), "utf8")).toContain("NEW_RELIC_OTLP_ENDPOINT=")
    expect(readFileSync(join(dir, ".env.local"), "utf8")).toContain("OTEL_LOGS_ENABLED=true")

    const walkthrough = await adapter.getWalkthroughData(secrets, config)
    expect(walkthrough.dashboardUrl).toContain("one.newrelic.com")
  })

  it("surfaces NerdGraph errors when creating an ingest key", async () => {
    globalThis.fetch = vi.fn(async () => jsonFetchResponse(200, {
      errors: [{ message: "access denied" }],
    })) as unknown as typeof fetch

    await expect(new NewRelicAdapter().provision(config, "NRAK-user"))
      .rejects.toThrow(/access denied/)
  })

  it("surfaces nested ingest-key create errors", async () => {
    globalThis.fetch = vi.fn(async () => jsonFetchResponse(200, {
      data: {
        apiAccessCreateKeys: {
          createdKeys: [],
          errors: [{ message: "quota exceeded" }],
        },
      },
    })) as unknown as typeof fetch

    await expect(new NewRelicAdapter().provision(config, "NRAK-user"))
      .rejects.toThrow(/quota exceeded/)
  })

  it("fails when NerdGraph omits the ingest key value", async () => {
    globalThis.fetch = vi.fn(async () => jsonFetchResponse(200, {
      data: {
        apiAccessCreateKeys: {
          createdKeys: [{ id: "key-1", name: "bootstrap" }],
        },
      },
    })) as unknown as typeof fetch

    await expect(new NewRelicAdapter().provision(config, "NRAK-user"))
      .rejects.toThrow(/did not return an ingest license key/)
  })

  it("fails validation when New Relic OTLP returns an error", async () => {
    globalThis.fetch = vi.fn(async () => jsonFetchResponse(403, "forbidden")) as unknown as typeof fetch
    const result = await new NewRelicAdapter().validate({
      accountId: 1,
      region: "eu",
      licenseKey: "NRAL",
      otlpEndpoint: "https://otlp.eu01.nr-data.net",
      otlpHeaders: "api-key=NRAL",
      serviceName: "next-app",
      ingestKeyId: "",
    }, { ...config, region: "eu" })
    expect(result.success).toBe(false)
    expect(result.details).toContain("403")
  })

  it("fails validation when New Relic OTLP throws", async () => {
    globalThis.fetch = vi.fn(async () => {
      throw new Error("timeout")
    }) as unknown as typeof fetch
    const result = await new NewRelicAdapter().validate({
      accountId: 1,
      region: "jp",
      licenseKey: "NRAL",
      otlpEndpoint: "https://otlp.jp.nr-data.net",
      otlpHeaders: "api-key=NRAL",
      serviceName: "next-app",
      ingestKeyId: "",
    }, { ...config, region: "jp" })
    expect(result.success).toBe(false)
    expect(result.details).toBe("timeout")
  })
})

describe("ast helpers", () => {
  it("finds entrypoints and wraps providers", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bootstrap-ast2-"))
    mkdirSync(join(dir, "app"), { recursive: true })
    const layout = join(dir, "app/layout.tsx")
    writeFileSync(
      layout,
      `export default function RootLayout({ children }: { children: React.ReactNode }) {
  return <html><body>{children}</body></html>
}
`,
      "utf8",
    )

    expect(findEntrypoint(dir)).toContain("layout.tsx")

    const project = createProject(dir)
    const source = project.addSourceFileAtPath(layout)
    ensureDefaultImport(source, "react", "React")
    ensureInitCall(source, 'console.log("boot")', "boot")
    const wrapped = wrapWithProvider(source, "Providers")
    expect(wrapped).toBe(true)
    await source.save()

    const text = readFileSync(layout, "utf8")
    expect(text).toContain("Providers")
    expect(text).toContain('console.log("boot")')
  })
})

describe("installer", () => {
  it("honors preferred package manager and dry-run install", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bootstrap-install-"))
    writeFileSync(join(dir, "yarn.lock"), "", "utf8")
    expect(detectPackageManager(dir)).toBe("yarn")
    expect(detectPackageManager(dir, "pnpm")).toBe("pnpm")

    const manager = await installPackages(dir, ["left-pad"], "npm", true)
    expect(manager).toBe("npm")
  })

  it("no-ops when package list is empty", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bootstrap-install-empty-"))
    const manager = await installPackages(dir, [], undefined, true)
    expect(manager).toBe("npm")
  })
})

describe("runner persistence and full pipeline", () => {
  it("saves sanitized config and secrets files", () => {
    const dir = mkdtempSync(join(tmpdir(), "bootstrap-save-"))
    const configPath = join(dir, "bootstrap.config.json")
    const secretsPath = join(dir, ".env.bootstrap")

    saveBootstrapConfig(
      configPath,
      {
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
        tokens: { sentry: "secret" },
        options: {
          dryRun: false,
          skipValidation: false,
          walkthrough: false,
          injectTestHarness: false,
          upgradeNext: false,
          allowUnsupportedNext: false,
        },
      },
      false,
    )

    const saved = JSON.parse(readFileSync(configPath, "utf8")) as {
      tokens?: unknown
    }
    expect(saved.tokens).toBeUndefined()

    saveBootstrapSecrets(secretsPath, {
      sentry: { dsn: "https://x@o.ingest.sentry.io/1", projectId: "1" },
    }, {
      tokens: {
        sentry: "sntrys_secret",
        posthog: "phx_secret",
      },
      outcomes: [
        {
          service: "posthog",
          stage: "provision",
          success: false,
          details: "plan limit",
        },
      ],
    })
    const secrets = readFileSync(secretsPath, "utf8")
    expect(secrets).toContain("SENTRY_MASTER_TOKEN=sntrys_secret")
    expect(secrets).toContain("POSTHOG_MASTER_TOKEN=phx_secret")
    expect(secrets).toContain("SENTRY_DSN=")
    expect(secrets).toContain("# posthog (provision): plan limit")
  })

  it("merges this run's services into an existing bootstrap config", () => {
    const incoming = {
      targetDir: "/tmp/app",
      services: {
        sentry: {
          enabled: true,
          mode: "create" as const,
          orgSlug: "acme",
          projectName: "web-v2",
          platform: "javascript-nextjs" as const,
        },
      },
      tokens: { sentry: "new-sentry" },
      options: {
        dryRun: false,
        skipValidation: false,
        walkthrough: true,
        injectTestHarness: false,
        upgradeNext: false,
        allowUnsupportedNext: false,
      },
    }
    const existing = {
      targetDir: "/tmp/old",
      services: {
        sentry: {
          enabled: true,
          mode: "create" as const,
          orgSlug: "acme",
          teamSlug: "platform",
          projectName: "web",
          platform: "javascript-nextjs" as const,
        },
        posthog: {
          enabled: true,
          mode: "create" as const,
          projectName: "web",
          host: "https://us.i.posthog.com",
        },
      },
      tokens: { sentry: "old-sentry", posthog: "phx_keep" },
      options: {
        dryRun: true,
        skipValidation: true,
        walkthrough: false,
        injectTestHarness: false,
        upgradeNext: false,
        allowUnsupportedNext: false,
      },
    }

    const merged = buildSavedBootstrapConfig(incoming, true, "merge", existing)
    expect(merged.services.posthog?.projectName).toBe("web")
    expect(merged.services.sentry?.projectName).toBe("web-v2")
    expect(merged.services.sentry?.teamSlug).toBe("platform")
    expect(merged.tokens).toEqual({ sentry: "new-sentry", posthog: "phx_keep" })
    expect(merged.options.walkthrough).toBe(true)
    expect(merged.targetDir).toBe("/tmp/app")

    const mergedWithoutTokens = buildSavedBootstrapConfig(
      incoming,
      false,
      "merge",
      existing,
    )
    expect(mergedWithoutTokens.tokens).toEqual({ posthog: "phx_keep" })

    const replaced = buildSavedBootstrapConfig(incoming, false, "replace", existing)
    expect(replaced.services.posthog).toBeUndefined()
    expect(replaced.tokens).toBeUndefined()
    expect(replaced.services.sentry?.projectName).toBe("web-v2")
  })

  it("merges this run into an existing bootstrap.config.json on disk", () => {
    const dir = mkdtempSync(join(tmpdir(), "bootstrap-merge-"))
    const configPath = join(dir, "bootstrap.config.json")
    saveBootstrapConfig(
      configPath,
      {
        targetDir: dir,
        services: {
          posthog: {
            enabled: true,
            mode: "create",
            projectName: "web",
            host: "https://us.i.posthog.com",
          },
        },
        tokens: { posthog: "phx_keep" },
        options: {
          dryRun: false,
          skipValidation: false,
          walkthrough: false,
          injectTestHarness: false,
          upgradeNext: false,
          allowUnsupportedNext: false,
        },
      },
      true,
    )
    saveBootstrapConfig(
      configPath,
      {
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
        tokens: { sentry: "sntrys_new" },
        options: {
          dryRun: false,
          skipValidation: false,
          walkthrough: false,
          injectTestHarness: false,
          upgradeNext: false,
          allowUnsupportedNext: false,
        },
      },
      true,
      "merge",
    )
    const saved = JSON.parse(readFileSync(configPath, "utf8")) as {
      services: { sentry?: unknown; posthog?: unknown }
      tokens?: { sentry?: string; posthog?: string }
    }
    expect(saved.services.posthog).toBeDefined()
    expect(saved.services.sentry).toBeDefined()
    expect(saved.tokens?.posthog).toBe("phx_keep")
    expect(saved.tokens?.sentry).toBe("sntrys_new")
  })

  it("returns undefined when an existing bootstrap config cannot be parsed", () => {
    const dir = mkdtempSync(join(tmpdir(), "bootstrap-bad-"))
    const configPath = join(dir, "bootstrap.config.json")
    writeFileSync(configPath, "{not-json", "utf8")
    expect(readExistingBootstrapConfig(configPath)).toBeUndefined()
  })

  it("provisions injects and validates with mocked APIs", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bootstrap-full-"))
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "app" }), "utf8")
    writeFileSync(join(dir, "pnpm-lock.yaml"), "", "utf8")

    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ slug: "acme", links: { regionUrl: "https://sentry.io" } }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify([]),
      })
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
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => "",
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ status: "active", name: "web" }),
      }) as unknown as typeof fetch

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
      tokens: { sentry: "sntrys_test" },
      options: {
        dryRun: false,
        skipValidation: false,
        walkthrough: true,
        injectTestHarness: true,
        upgradeNext: false,
        allowUnsupportedNext: false,
        packageManager: "npm",
      },
    })

    expect(result.provisioned).toEqual(["sentry"])
    expect(result.validation[0]?.success).toBe(true)
    expect(readFileSync(join(dir, "sentry.client.config.ts"), "utf8")).toContain("Sentry.init")
    expect(readFileSync(join(dir, "instrumentation.ts"), "utf8")).toContain("runStartupChecks")
    expect(readFileSync(join(dir, "lib/startup-platforms.ts"), "utf8")).toContain("\"sentry\"")
    expect(readFileSync(join(dir, "app/platform-lab/page.tsx"), "utf8")).toContain("turso")
    expect(readFileSync(join(dir, "app/api/platform-lab/route.ts"), "utf8")).toContain("api.resend.com")
    expect(readFileSync(join(dir, "app/api/platform-lab/route.ts"), "utf8")).toContain("api.twilio.com")
    expect(readFileSync(join(dir, "app/api/platform-lab/route.ts"), "utf8")).toContain("api.telnyx.com")
  })

  it("continues provisioning after a vendor API failure", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bootstrap-partial-"))
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "app" }), "utf8")

    globalThis.fetch = vi.fn()
      .mockRejectedValueOnce(new Error("Sentry API unavailable"))
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        text: async () => JSON.stringify({ id: 42, name: "web", api_token: "phc_test" }),
      }) as unknown as typeof fetch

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
        posthog: {
          enabled: true,
          mode: "create",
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
        injectTestHarness: false,
        upgradeNext: false,
        allowUnsupportedNext: false,
        packageManager: "npm",
      },
    })

    expect(result.failed).toContain("sentry")
    expect(result.provisioned).toContain("posthog")
    expect(result.failed).not.toContain("posthog")
    expect(result.outcomes.find((o) => o.service === "sentry" && !o.success)?.details)
      .toMatch(/Sentry API unavailable/)
  })
})

describe("ui helpers", () => {
  it("renders walkthrough and logger table output", () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined)
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined)

    renderWalkthrough([
      {
        service: "Sentry",
        data: {
          resourceName: "acme/web",
          dashboardUrl: "https://sentry.io/organizations/acme/projects/web/",
          liveStatus: { status: "active", nested: { ok: true } },
        },
      },
    ])

    logger.info("hello")
    logger.success("ok")
    logger.warn("careful")
    logger.error("bad")
    logger.step(1, 2, "step")
    logger.debug("hidden")
    logger.table([
      { Service: "sentry", Status: "PASS", Details: "ok" },
    ])
    logger.table([])

    expect(logSpy).toHaveBeenCalled()
    expect(errSpy).toHaveBeenCalled()
  })
})
