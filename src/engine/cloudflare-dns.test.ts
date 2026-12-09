import { afterEach, describe, expect, it, vi } from "vitest"

const spawnMock = vi.fn((..._args: unknown[]) => ({ unref: vi.fn() }))
const passwordMock = vi.fn(async (..._args: unknown[]) => "typed-token")
const isCancelMock = vi.fn((..._args: unknown[]) => false)

vi.mock("node:child_process", () => ({
  spawn: spawnMock,
}))

vi.mock("@clack/prompts", () => ({
  isCancel: (value: unknown) => isCancelMock(value),
  password: (options: unknown) => passwordMock(options),
}))

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
  spawnMock.mockClear()
  passwordMock.mockClear()
  isCancelMock.mockClear()
  vi.unstubAllGlobals()
  delete process.env.CLOUDFLARE_API_TOKEN
})

describe("openBrowser", () => {
  it("uses the platform-specific opener", async () => {
    const { openBrowser } = await import("./cloudflare-dns.js")
    const original = Object.getOwnPropertyDescriptor(process, "platform")

    openBrowser("https://example.com")
    expect(spawnMock).toHaveBeenCalled()
    expect(String(spawnMock.mock.calls[0]?.[0])).toMatch(/open|cmd|xdg-open/)

    Object.defineProperty(process, "platform", { configurable: true, value: "win32" })
    openBrowser("https://example.com")
    expect(spawnMock.mock.calls.at(-1)?.[0]).toBe("cmd")

    Object.defineProperty(process, "platform", { configurable: true, value: "linux" })
    openBrowser("https://example.com")
    expect(spawnMock.mock.calls.at(-1)?.[0]).toBe("xdg-open")

    if (original) {
      Object.defineProperty(process, "platform", original)
    }
  })
})

describe("promptCloudflareApiToken TTY", () => {
  it("opens the token page and returns the pasted token", async () => {
    vi.stubGlobal("process", {
      ...process,
      stdin: { ...process.stdin, isTTY: true },
      platform: process.platform,
      env: process.env,
    })
    Object.defineProperty(process.stdin, "isTTY", {
      configurable: true,
      value: true,
    })

    const { promptCloudflareApiToken } = await import("./cloudflare-dns.js")
    const token = await promptCloudflareApiToken()
    expect(token).toBe("typed-token")
    expect(spawnMock).toHaveBeenCalled()
    expect(passwordMock).toHaveBeenCalled()
  })

  it("returns undefined when the prompt is cancelled", async () => {
    Object.defineProperty(process.stdin, "isTTY", {
      configurable: true,
      value: true,
    })
    isCancelMock.mockReturnValue(true)
    passwordMock.mockResolvedValueOnce("ignored")

    const { promptCloudflareApiToken } = await import("./cloudflare-dns.js")
    const token = await promptCloudflareApiToken()
    expect(token).toBeUndefined()
  })
})

describe("Cloudflare API errors", () => {
  it("throws when Cloudflare returns success false", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        success: false,
        errors: [{ message: "Invalid token" }],
      }),
    }) as unknown as typeof fetch

    const { verifyCloudflareToken } = await import("./cloudflare-dns.js")
    await expect(verifyCloudflareToken("bad")).rejects.toThrow(/Invalid token/)
  })

  it("resolves a parent zone for a subdomain", async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes("/zones?name=www.example.com")) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ success: true, result: [] }),
        }
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          success: true,
          result: [{ id: "zone-parent", name: "example.com" }],
        }),
      }
    }) as unknown as typeof fetch

    const { findCloudflareZoneId } = await import("./cloudflare-dns.js")
    await expect(findCloudflareZoneId("tok", "www.example.com")).resolves.toBe("zone-parent")
  })
})
