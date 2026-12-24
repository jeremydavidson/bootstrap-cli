import { existsSync, mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import { StripeAdapter } from "../src/adapters/stripe.adapter.js"

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
  vi.restoreAllMocks()
})

describe("StripeAdapter", () => {
  it("verifies an existing account and injects server helpers", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      id: "acct_placeholder",
    }), { status: 200 }))
    globalThis.fetch = fetchMock as typeof fetch
    const adapter = new StripeAdapter()
    const config = {
      enabled: true,
      mode: "existing" as const,
      productName: "Bootstrap Product",
      priceAmount: 1000,
      currency: "usd",
      publishableKey: "pk_placeholder",
    }

    const secrets = await adapter.provision(config, "sk_placeholder")
    const dir = mkdtempSync(join(tmpdir(), "bootstrap-stripe-"))
    await adapter.injectCode(dir, secrets, config)

    expect(secrets.accountId).toBe("acct_placeholder")
    expect(readFileSync(join(dir, ".env.local"), "utf8"))
      .toContain("STRIPE_SECRET_KEY=sk_placeholder")
    expect(existsSync(join(dir, "lib/stripe.ts"))).toBe(true)
    expect(readFileSync(join(dir, "lib/stripe.ts"), "utf8"))
      .toContain("STRIPE_SECRET_KEY is not set")
    expect(fetchMock.mock.calls[0]?.[0]).toBe("https://api.stripe.com/v1/account")
  })

  it("creates a recurring sample product and price", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "acct_placeholder" }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "prod_placeholder" }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "price_placeholder" }), { status: 200 }))
    globalThis.fetch = fetchMock as typeof fetch

    const secrets = await new StripeAdapter().provision({
      enabled: true,
      mode: "create",
      productName: "Bootstrap Product",
      priceAmount: 1200,
      currency: "usd",
    }, "sk_placeholder")

    expect(secrets.productId).toBe("prod_placeholder")
    expect(secrets.priceId).toBe("price_placeholder")
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({
      method: "POST",
      headers: { "Idempotency-Key": "bootstrap-cli-product-Bootstrap Product" },
    })
    expect(fetchMock.mock.calls[2]?.[1]).toMatchObject({
      headers: { "Idempotency-Key": "bootstrap-cli-price-Bootstrap Product-usd-1200" },
    })
    expect(String(fetchMock.mock.calls[2]?.[1]?.body))
      .toContain("recurring%5Binterval%5D=month")
  })

  it("reports Stripe validation errors", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: { message: "invalid key" } }), { status: 401 }),
    ) as typeof fetch

    const result = await new StripeAdapter().validate({
      accountId: "acct_placeholder",
      secretKey: "sk_placeholder",
    }, {
      enabled: true,
      mode: "existing",
      productName: "Bootstrap Product",
      priceAmount: 1000,
      currency: "usd",
    })

    expect(result.success).toBe(false)
    expect(result.details).toContain("invalid key")
  })

  it("validates a reachable account and builds walkthrough data", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      id: "acct_placeholder",
    }), { status: 200 })) as typeof fetch
    const adapter = new StripeAdapter()
    const secrets = {
      accountId: "acct_placeholder",
      secretKey: "sk_placeholder",
      productId: "prod_placeholder",
      priceId: "price_placeholder",
    }

    const result = await adapter.validate(secrets, {
      enabled: true,
      mode: "existing",
      productName: "Bootstrap Product",
      priceAmount: 1000,
      currency: "usd",
    })
    const walkthrough = await adapter.getWalkthroughData(secrets, {
      enabled: true,
      mode: "existing",
      productName: "Bootstrap Product",
      priceAmount: 1000,
      currency: "usd",
    })

    expect(result.success).toBe(true)
    expect(walkthrough.liveStatus.priceId).toBe("price_placeholder")
  })

  it("rejects an empty Stripe secret key", async () => {
    await expect(new StripeAdapter().provision({
      enabled: true,
      mode: "existing",
      productName: "Bootstrap Product",
      priceAmount: 1000,
      currency: "usd",
    }, " ")).rejects.toThrow("secret key is empty")
  })
})
