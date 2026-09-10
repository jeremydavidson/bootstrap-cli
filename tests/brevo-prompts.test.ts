import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@clack/prompts", () => ({
  confirm: vi.fn(),
  isCancel: vi.fn(() => false),
  text: vi.fn(),
}))

import * as prompts from "@clack/prompts"

import { BrevoAdapter } from "../src/adapters/brevo.adapter.js"

const originalFetch = globalThis.fetch

describe("Brevo existing-domain prompts", () => {
  beforeEach(() => {
    vi.mocked(prompts.text).mockReset()
    vi.mocked(prompts.confirm).mockReset()
    vi.mocked(prompts.isCancel).mockReset()
    vi.mocked(prompts.isCancel).mockReturnValue(false)
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
    vi.restoreAllMocks()
  })

  it("confirms reuse and skips further Brevo questions when the domain is authenticated", async () => {
    vi.mocked(prompts.text).mockResolvedValueOnce("disruptdev.com")
    vi.mocked(prompts.confirm).mockResolvedValueOnce(true)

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
              domain_name: "disruptdev.com",
              authenticated: true,
              verified: true,
            }],
          }),
        }
      }

      if (url.includes("/senders/domains/disruptdev.com") && method === "GET") {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            domain: "disruptdev.com",
            verified: true,
            authenticated: true,
            dns_records: {},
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
              email: "hello@disruptdev.com",
              name: "Disrupt Dev",
              active: true,
            }],
          }),
        }
      }

      throw new Error(`Unexpected ${method} ${url}`)
    }) as unknown as typeof fetch

    const config = await new BrevoAdapter().promptOptions({
      masterToken: "xkeysib-test",
    })

    expect(config).toEqual({
      enabled: true,
      mode: "existing",
      domain: "disruptdev.com",
      fromEmail: "hello@disruptdev.com",
      fromName: "Disrupt Dev",
      applyDnsViaCloudflare: false,
      brandedSubdomain: "",
    })
    expect(vi.mocked(prompts.text)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(prompts.confirm)).toHaveBeenCalledTimes(1)
  })

  it("continues full setup when the domain is not authenticated yet", async () => {
    vi.mocked(prompts.text)
      .mockResolvedValueOnce("new.example.com")
      .mockResolvedValueOnce("hello@new.example.com")
      .mockResolvedValueOnce("Bootstrap")
      .mockResolvedValueOnce("you@example.com")
      .mockResolvedValueOnce("mail")
    vi.mocked(prompts.confirm).mockResolvedValueOnce(true)

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith("/senders/domains")) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            domains: [{
              id: 7,
              domain_name: "new.example.com",
              authenticated: false,
              verified: false,
            }],
          }),
        }
      }
      if (url.includes("/senders/domains/new.example.com")) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            domain: "new.example.com",
            authenticated: false,
            verified: false,
            dns_records: {},
          }),
        }
      }
      throw new Error(`Unexpected ${url}`)
    }) as unknown as typeof fetch

    const config = await new BrevoAdapter().promptOptions({
      masterToken: "xkeysib-test",
    })

    expect(config.mode).toBe("create")
    expect(config.domain).toBe("new.example.com")
    expect(config.applyDnsViaCloudflare).toBe(true)
    expect(vi.mocked(prompts.text).mock.calls.length).toBeGreaterThan(1)
  })
})
