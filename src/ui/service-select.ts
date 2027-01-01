import { type ServiceId, ServiceIdSchema } from "../config/schema.js"

/**
 * Display groups for the interactive service picker, in alphabetical order.
 */
export const SERVICE_SELECT_GROUPS = [
  "Authentication",
  "Data and storage",
  "Messaging",
  "Observability and analytics",
  "Payments and search",
] as const

/**
 * One grouped service picker category.
 */
export type ServiceSelectGroup = (typeof SERVICE_SELECT_GROUPS)[number]

/**
 * Minimal adapter fields needed to build grouped multiselect options.
 */
export interface ServiceSelectAdapter {
  id: string
  name: string
}

/**
 * One selectable row in the grouped service prompt.
 */
export interface ServiceSelectOption {
  value: ServiceId
  label: string
  hint?: string
}

const GROUP_BY_SERVICE: Record<ServiceId, ServiceSelectGroup> = {
  "better-auth": "Authentication",
  clerk: "Authentication",
  neon: "Data and storage",
  r2: "Data and storage",
  s3: "Data and storage",
  supabase: "Data and storage",
  turso: "Data and storage",
  upstash: "Data and storage",
  brevo: "Messaging",
  resend: "Messaging",
  ses: "Messaging",
  telnyx: "Messaging",
  twilio: "Messaging",
  betterstack: "Observability and analytics",
  datadog: "Observability and analytics",
  grafana: "Observability and analytics",
  newrelic: "Observability and analytics",
  otlp: "Observability and analytics",
  posthog: "Observability and analytics",
  sentry: "Observability and analytics",
  "vercel-analytics": "Observability and analytics",
  algolia: "Payments and search",
  stripe: "Payments and search",
}

/**
 * Returns the display group for a service id.
 *
 * @param id - Supported service identifier.
 * @returns Prompt category label.
 */
export function serviceSelectGroup(id: ServiceId): ServiceSelectGroup {
  return GROUP_BY_SERVICE[id]
}

/**
 * Builds alphabetically sorted Clack groupMultiselect options.
 *
 * @param adapters - Registered adapters to offer in the prompt.
 * @returns Group name to sorted service options.
 */
export function buildServiceSelectOptions(
  adapters: readonly ServiceSelectAdapter[],
): Record<ServiceSelectGroup, ServiceSelectOption[]> {
  const grouped = Object.fromEntries(
    SERVICE_SELECT_GROUPS.map((group) => [group, [] as ServiceSelectOption[]]),
  ) as Record<ServiceSelectGroup, ServiceSelectOption[]>

  for (const adapter of adapters) {
    const id = ServiceIdSchema.parse(adapter.id)
    grouped[serviceSelectGroup(id)].push({
      value: id,
      label: adapter.name,
      ...(id === "brevo" ? { hint: "unlimited domains" } : {}),
    })
  }

  for (const group of SERVICE_SELECT_GROUPS) {
    grouped[group].sort((left, right) => left.label.localeCompare(right.label))
  }

  return grouped
}
