import type {
  StripeServiceConfig,
  ValidationResult,
  WalkthroughData,
} from "../config/schema.js"
import { StripeServiceConfigSchema } from "../config/schema.js"
import { writeBoilerplate } from "../engine/ast.js"
import { upsertEnvVars } from "../engine/env.js"
import { logger } from "../ui/logger.js"
import type { ServiceAdapter } from "./base.js"

const STRIPE_API = "https://api.stripe.com/v1"

export const StripeAdapterConfigSchema = StripeServiceConfigSchema
export type StripeAdapterConfig = StripeServiceConfig

export interface StripeSecrets {
  accountId: string
  secretKey: string
  publishableKey?: string
  productId?: string
  priceId?: string
}

interface StripeAccount {
  id: string
  business_profile?: { name?: string }
}

interface StripeProduct {
  id: string
}

interface StripePrice {
  id: string
}

async function stripeRequest<T>(
  path: string,
  secretKey: string,
  init: RequestInit = {},
): Promise<T> {
  const response = await fetch(`${STRIPE_API}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${secretKey}`,
      ...(init.body ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
      ...init.headers,
    },
  })
  const body = await response.text()
  const payload = body ? JSON.parse(body) as unknown : {}
  if (!response.ok) {
    const message = payload && typeof payload === "object" && "error" in payload
      ? String((payload as { error?: { message?: string } }).error?.message ?? body)
      : body
    throw new Error(`Stripe HTTP ${response.status}: ${message}`)
  }
  return payload as T
}

function formBody(values: Record<string, string | number>): string {
  return new URLSearchParams(
    Object.entries(values).map(([key, value]) => [key, String(value)]),
  ).toString()
}

export class StripeAdapter
implements ServiceAdapter<StripeAdapterConfig, StripeSecrets> {
  readonly id = "stripe"
  readonly name = "Stripe"
  readonly category = "payments" as const
  readonly packages = ["stripe", "@stripe/stripe-js"]

  async promptOptions(): Promise<StripeAdapterConfig> {
    const { select, text } = await import("@clack/prompts")
    const mode = await select({
      message: "Stripe account setup",
      options: [
        { value: "existing", label: "Use the connected Stripe account" },
        { value: "create", label: "Create a sample product and price" },
      ],
    })
    if (typeof mode !== "string") {
      throw new Error("Cancelled")
    }
    const publishableKey = await text({
      message: "Stripe publishable key (optional)",
      placeholder: "pk_test_…",
    })
    if (typeof publishableKey !== "string") {
      throw new Error("Cancelled")
    }
    return {
      enabled: true,
      mode: mode as StripeAdapterConfig["mode"],
      publishableKey: publishableKey || undefined,
      productName: "Bootstrap Product",
      priceAmount: 1000,
      currency: "usd",
    }
  }

  async provision(
    config: StripeAdapterConfig,
    masterToken: string,
  ): Promise<StripeSecrets> {
    const secretKey = masterToken.trim()
    if (!secretKey) {
      throw new Error("Stripe secret key is empty")
    }
    const account = await stripeRequest<StripeAccount>("/account", secretKey)
    const secrets: StripeSecrets = {
      accountId: account.id,
      secretKey,
      publishableKey: config.publishableKey,
    }
    if (config.mode === "create") {
      logger.info(`Creating Stripe product "${config.productName}"…`)
      const product = await stripeRequest<StripeProduct>("/products", secretKey, {
        method: "POST",
        headers: {
          "Idempotency-Key": `bootstrap-cli-product-${config.productName}`,
        },
        body: formBody({ name: config.productName }),
      })
      const price = await stripeRequest<StripePrice>("/prices", secretKey, {
        method: "POST",
        headers: {
          "Idempotency-Key": `bootstrap-cli-price-${config.productName}-${config.currency}-${config.priceAmount}`,
        },
        body: formBody({
          "product": product.id,
          "unit_amount": config.priceAmount,
          "currency": config.currency,
          "recurring[interval]": "month",
        }),
      })
      secrets.productId = product.id
      secrets.priceId = price.id
    }
    logger.success(`Stripe account ready: ${account.id}`)
    return secrets
  }

  async injectCode(
    targetDir: string,
    secrets: StripeSecrets,
    _config: StripeAdapterConfig,
  ): Promise<void> {
    upsertEnvVars(targetDir, {
      STRIPE_SECRET_KEY: secrets.secretKey,
      ...(secrets.publishableKey
        ? { NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: secrets.publishableKey }
        : {}),
      ...(secrets.productId ? { STRIPE_PRODUCT_ID: secrets.productId } : {}),
      ...(secrets.priceId ? { STRIPE_PRICE_ID: secrets.priceId } : {}),
    })
    writeBoilerplate(
      targetDir,
      "lib/stripe.ts",
      `import Stripe from "stripe"

export function createStripeClient(): Stripe {
  const secretKey = process.env.STRIPE_SECRET_KEY
  if (!secretKey) {
    throw new Error("STRIPE_SECRET_KEY is not set")
  }
  return new Stripe(secretKey)
}

export const stripe = process.env.STRIPE_SECRET_KEY
  ? createStripeClient()
  : undefined
`,
    )
  }

  async validate(
    secrets: StripeSecrets,
    _config: StripeAdapterConfig,
  ): Promise<ValidationResult> {
    try {
      const account = await stripeRequest<StripeAccount>("/account", secrets.secretKey)
      return {
        success: Boolean(account.id),
        details: `Verified Stripe account ${account.id} is reachable`,
      }
    } catch (error) {
      return {
        success: false,
        details: error instanceof Error ? error.message : String(error),
      }
    }
  }

  async getWalkthroughData(
    secrets: StripeSecrets,
    _config: StripeAdapterConfig,
  ): Promise<WalkthroughData> {
    return {
      resourceName: secrets.accountId,
      dashboardUrl: "https://dashboard.stripe.com",
      liveStatus: {
        accountId: secrets.accountId,
        productId: secrets.productId,
        priceId: secrets.priceId,
      },
    }
  }
}

export const stripeAdapter = new StripeAdapter()
