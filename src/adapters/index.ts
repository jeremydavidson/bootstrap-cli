import type { ServiceId } from "../config/schema.js"
import { algoliaAdapter } from "./algolia.adapter.js"
import type { AnyServiceAdapter } from "./base.js"
import { betterAuthAdapter } from "./better-auth.adapter.js"
import { betterstackAdapter } from "./betterstack.adapter.js"
import { brevoAdapter } from "./brevo.adapter.js"
import { clerkAdapter } from "./clerk.adapter.js"
import { datadogAdapter } from "./datadog.adapter.js"
import { grafanaAdapter } from "./grafana.adapter.js"
import { neonAdapter } from "./neon.adapter.js"
import { newrelicAdapter } from "./newrelic.adapter.js"
import { otlpAdapter } from "./otlp.adapter.js"
import { posthogAdapter } from "./posthog.adapter.js"
import { r2Adapter } from "./r2.adapter.js"
import { resendAdapter } from "./resend.adapter.js"
import { s3Adapter } from "./s3.adapter.js"
import { sentryAdapter } from "./sentry.adapter.js"
import { sesAdapter } from "./ses.adapter.js"
import { stripeAdapter } from "./stripe.adapter.js"
import { supabaseAdapter } from "./supabase.adapter.js"
import { telnyxAdapter } from "./telnyx.adapter.js"
import { tursoAdapter } from "./turso.adapter.js"
import { twilioAdapter } from "./twilio.adapter.js"
import { upstashAdapter } from "./upstash.adapter.js"
import { vercelAnalyticsAdapter } from "./vercel-analytics.adapter.js"

/**
 * Built-in service adapters keyed by {@link ServiceId}.
 */
const ADAPTERS = {
  algolia: algoliaAdapter,
  sentry: sentryAdapter,
  posthog: posthogAdapter,
  resend: resendAdapter,
  r2: r2Adapter,
  s3: s3Adapter,
  brevo: brevoAdapter,
  ses: sesAdapter,
  twilio: twilioAdapter,
  telnyx: telnyxAdapter,
  betterstack: betterstackAdapter,
  "better-auth": betterAuthAdapter,
  datadog: datadogAdapter,
  turso: tursoAdapter,
  grafana: grafanaAdapter,
  newrelic: newrelicAdapter,
  otlp: otlpAdapter,
  clerk: clerkAdapter,
  stripe: stripeAdapter,
  neon: neonAdapter,
  supabase: supabaseAdapter,
  upstash: upstashAdapter,
  "vercel-analytics": vercelAnalyticsAdapter,
} as const satisfies Record<ServiceId, AnyServiceAdapter>

/**
 * Map of service id to its registered adapter instance.
 */
export type AdapterRegistry = typeof ADAPTERS

/**
 * Returns the adapter registered for a service id.
 *
 * @param id - Supported service identifier.
 * @returns Adapter implementing the shared ServiceAdapter contract.
 */
export function getAdapter(id: ServiceId): AnyServiceAdapter {
  return ADAPTERS[id]
}

/**
 * Lists every registered service adapter.
 *
 * @returns Adapter instances in registry order.
 */
export function listAdapters(): AnyServiceAdapter[] {
  return Object.values(ADAPTERS)
}

/**
 * Filters service ids that are present and not explicitly disabled.
 *
 * @param services - Partial services block from bootstrap config.
 * @returns Enabled service identifiers.
 */
export function getEnabledServiceIds(
  services: Partial<Record<ServiceId, { enabled?: boolean } | undefined>>,
): ServiceId[] {
  return (Object.keys(ADAPTERS) as ServiceId[]).filter((id) => {
    const cfg = services[id]
    return Boolean(cfg && cfg.enabled !== false)
  })
}

/**
 * Registry of all built-in service adapters keyed by {@link ServiceId}.
 */
export { ADAPTERS }
