import { z } from "zod"

import type {
  BrevoServiceConfig,
  ValidationResult,
  WalkthroughData,
} from "../config/schema.js"
import { BrevoServiceConfigSchema } from "../config/schema.js"
import { writeBoilerplate } from "../engine/ast.js"
import {
  openBrowser,
  promptCloudflareApiToken,
  upsertCloudflareDnsRecords,
} from "../engine/cloudflare-dns.js"
import { upsertEnvVars } from "../engine/env.js"
import { fetchJson, HttpError } from "../engine/http.js"
import { logger } from "../ui/logger.js"
import type { PromptOptionsContext, ServiceAdapter } from "./base.js"

/**
 * Brevo dashboard URL for managing authorised API client IPs.
 */
export const BREVO_AUTHORIZED_IPS_URL = "https://app.brevo.com/security/authorised_ips"

/**
 * Matches Brevo authorised-IP error messages and captures the blocked IP.
 */
const BREVO_UNRECOGNIZED_IP_RE = /unrecogni[sz]ed\s+IP\s+address(?:\s+(\d{1,3}(?:\.\d{1,3}){3}))?/i

/**
 * Zod schema for interactive/runtime config used by the Brevo transactional email adapter.
 */
export const BrevoAdapterConfigSchema = BrevoServiceConfigSchema

/**
 * Runtime configuration for the Brevo transactional email adapter.
 */
export type BrevoAdapterConfig = BrevoServiceConfig

/**
 * DNS record required to authenticate a Brevo sending domain.
 */
export interface BrevoDnsRecord {
  type: string
  hostName: string
  value: string
  status: boolean
}

/**
 * Formats Brevo DNS records as copy/paste-friendly instructions for DNS providers.
 */
export function formatBrevoDnsInstructions(
  domain: string,
  records: BrevoDnsRecord[],
): string {
  const lines: string[] = [
    `Brevo DNS records for ${domain}`,
    "Add each record at your DNS provider (Cloudflare, Route53, Namecheap, etc.).",
    "Host \"@\" means the zone apex (root of the domain).",
    "",
  ]

  if (records.length === 0) {
    lines.push("No DNS records were returned. Check https://app.brevo.com/senders/domains")
    return lines.join("\n")
  }

  for (const [index, record] of records.entries()) {
    const host = normalizeDnsHost(record.hostName, domain)
    lines.push(`--- Record ${index + 1} ---`)
    lines.push(`Type:  ${record.type}`)
    lines.push(`Host:  ${host}`)
    lines.push(`Value: ${record.value}`)
    lines.push("TTL:   3600 (or Auto)")
    lines.push("")
    lines.push("Copy-paste row:")
    lines.push(`${record.type}\t${host}\t${record.value}`)
    lines.push("")
  }

  lines.push("After DNS propagates, authenticate the domain in Brevo or re-run with attemptAuthenticate: true.")
  return lines.join("\n")
}

/**
 * Normalizes dns host.
 */
function normalizeDnsHost(hostName: string, domain: string): string {
  const trimmed = hostName.trim()
  if (trimmed === "" || trimmed === "@" || trimmed === domain) {
    return "@"
  }
  const withoutTrailingDot = trimmed.replace(/\.$/, "")
  if (withoutTrailingDot === domain || withoutTrailingDot.endsWith(`.${domain}`)) {
    const relative = withoutTrailingDot === domain
      ? "@"
      : withoutTrailingDot.slice(0, -(domain.length + 1))
    return relative.length > 0 ? relative : "@"
  }
  return withoutTrailingDot.replace(/\.$/, "") || "@"
}

/**
 * Secrets and resource ids produced by Brevo transactional email provisioning.
 */
export interface BrevoSecrets {
  apiKey: string
  domainId: string
  domainName: string
  authenticated: boolean
  verified: boolean
  dnsRecords: BrevoDnsRecord[]
  senderId?: string
  fromEmail?: string
  cloudflareApiToken?: string
  dnsAppliedViaCloudflare?: boolean
}

/**
 * Zod schema for brevo dns record.
 */
const BrevoDnsRecordSchema = z.object({
  host_name: z.union([z.string(), z.null()]).optional().transform((v) => v ?? ""),
  type: z.union([z.string(), z.number()]).transform((v) => String(v)),
  value: z.union([z.string(), z.number()]).transform((v) => String(v)),
  status: z.union([z.boolean(), z.number(), z.null()]).optional()
    .transform((v) => Boolean(v)),
}).passthrough()

/**
 * Zod schema for brevo dns records object.
 */
const BrevoDnsRecordsObjectSchema = z.object({
  brevo_code: z.union([BrevoDnsRecordSchema, z.null()]).optional(),
  dkim_record: z.union([BrevoDnsRecordSchema, z.null()]).optional(),
  dkim1Record: z.union([BrevoDnsRecordSchema, z.null()]).optional(),
  dkim2Record: z.union([BrevoDnsRecordSchema, z.null()]).optional(),
  dmarc_record: z.union([BrevoDnsRecordSchema, z.null()]).optional(),
}).passthrough()

/**
 * Zod schema for brevo create domain.
 */
const BrevoCreateDomainSchema = z.object({
  id: z.union([z.string(), z.number()]),
  domain_name: z.string(),
  message: z.string().optional(),
  domain_provider: z.string().optional(),
  dns_records: BrevoDnsRecordsObjectSchema.optional(),
}).passthrough()

/**
 * Zod schema for brevo domain config.
 */
const BrevoDomainConfigSchema = z.object({
  domain: z.string().optional(),
  domain_name: z.string().optional(),
  verified: z.union([z.boolean(), z.number(), z.string()]).optional()
    .transform((v) => coerceBrevoFlag(v)),
  authenticated: z.union([z.boolean(), z.number(), z.string()]).optional()
    .transform((v) => coerceBrevoFlag(v)),
  dns_records: BrevoDnsRecordsObjectSchema.optional(),
}).passthrough()

/**
 * Zod schema for brevo sender.
 */
const BrevoSenderSchema = z.object({
  id: z.union([z.string(), z.number()]),
  email: z.string().optional(),
  name: z.string().optional(),
  active: z.boolean().optional(),
})

/**
 * Zod schema for brevo senders list.
 */
const BrevoSendersListSchema = z.object({
  senders: z.array(BrevoSenderSchema).default([]),
})

/**
 * Zod schema for brevo domain list item.
 */
const BrevoDomainListItemSchema = z.object({
  id: z.union([z.string(), z.number()]).optional(),
  domain_name: z.string(),
  authenticated: z.union([z.boolean(), z.number(), z.string()]).optional()
    .transform((v) => coerceBrevoFlag(v)),
  verified: z.union([z.boolean(), z.number(), z.string()]).optional()
    .transform((v) => coerceBrevoFlag(v)),
}).passthrough()

/**
 * Zod schema for brevo domains list.
 */
const BrevoDomainsListSchema = z.object({
  domains: z.array(BrevoDomainListItemSchema).default([]),
  count: z.number().optional(),
  current_page: z.number().optional(),
  total_pages: z.number().optional(),
}).passthrough()

/**
 * Brevo sometimes returns auth flags as booleans, 0/1, or strings.
 */
export function coerceBrevoFlag(value: unknown): boolean {
  if (typeof value === "boolean") {
    return value
  }
  if (typeof value === "number") {
    return value !== 0
  }
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase()
    return normalized === "true" || normalized === "1" || normalized === "yes"
  }
  return false
}

/**
 * Whether a Brevo domain is ready to reuse for another project.
 */
export function isBrevoDomainConfigured(status: {
  exists: boolean
  authenticated?: boolean
  verified?: boolean
}): boolean {
  if (!status.exists) {
    return false
  }
  return Boolean(status.authenticated || status.verified)
}

/**
 * Best-effort domain list extraction when Zod rejects the Brevo payload.
 */
export function extractBrevoDomainList(payload: unknown): Array<{
  id?: string | number
  domain_name: string
  authenticated?: boolean
  verified?: boolean
}> {
  if (!payload || typeof payload !== "object") {
    return []
  }
  const root = payload as Record<string, unknown>
  const domains = root.domains
  if (!Array.isArray(domains)) {
    return []
  }
  const results: Array<{
    id?: string | number
    domain_name: string
    authenticated?: boolean
    verified?: boolean
  }> = []
  for (const item of domains) {
    if (!item || typeof item !== "object") {
      continue
    }
    const row = item as Record<string, unknown>
    if (typeof row.domain_name !== "string" || row.domain_name.trim().length === 0) {
      continue
    }
    results.push({
      id: typeof row.id === "string" || typeof row.id === "number" ? row.id : undefined,
      domain_name: row.domain_name,
      authenticated: coerceBrevoFlag(row.authenticated),
      verified: coerceBrevoFlag(row.verified),
    })
  }
  return results
}

/**
 * Collect dns record.
 */
function collectDnsRecord(value: unknown, records: BrevoDnsRecord[]): void {
  if (value == null) {
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectDnsRecord(item, records)
    }
    return
  }
  if (typeof value !== "object") {
    return
  }
  const record = value as Record<string, unknown>
  const type = record.type == null ? "" : String(record.type)
  const recordValue = record.value == null ? "" : String(record.value)
  if (!type || !recordValue) {
    return
  }
  const hostRaw = record.host_name
  records.push({
    type,
    hostName: hostRaw == null || hostRaw === "" ? "@" : String(hostRaw),
    value: recordValue,
    status: Boolean(record.status),
  })
}

/**
 * Dns record key.
 */
function dnsRecordKey(record: BrevoDnsRecord): string {
  const host = record.hostName.trim().replace(/\.$/, "").toLowerCase() || "@"
  return `${record.type.toUpperCase()}:${host}`
}

/**
 * Merges dns records.
 */
function mergeDnsRecords(
  base: BrevoDnsRecord[],
  extra: BrevoDnsRecord[],
): BrevoDnsRecord[] {
  const merged = [...base]
  const seen = new Set(merged.map(dnsRecordKey))
  for (const record of extra) {
    const key = dnsRecordKey(record)
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    merged.push(record)
  }
  return merged
}

/**
 * To dns records.
 */
function toDnsRecords(
  dns?: z.infer<typeof BrevoDnsRecordsObjectSchema> | Record<string, unknown> | null,
): BrevoDnsRecord[] {
  if (!dns || typeof dns !== "object") {
    return []
  }
  const records: BrevoDnsRecord[] = []
  for (const value of Object.values(dns)) {
    collectDnsRecord(value, records)
  }
  return records
}

/**
 * Brevo labels dotted domains with hyphens in CNAME targets
 * (example.com → example-com).
 */
export function brevoDnsDomainLabel(domain: string): string {
  return domain.trim().toLowerCase().replace(/\./g, "-")
}

/**
 * Branding CNAMEs are not returned by GET /v3/senders/domains/{domain}.
 * They follow Brevo's documented pattern for a branded prefix.
 */
export function buildBrevoBrandingRecords(
  domain: string,
  prefix: string,
): BrevoDnsRecord[] {
  const host = prefix.trim().replace(/\.$/, "").toLowerCase()
  if (!host) {
    return []
  }
  const slug = brevoDnsDomainLabel(domain)
  return [
    {
      type: "CNAME",
      hostName: host,
      value: `${host}-${slug}.brand.brevosend.com`,
      status: false,
    },
    {
      type: "CNAME",
      hostName: `r.${host}`,
      value: `${host}-${slug}.r.brand.brevosend.com`,
      status: false,
    },
    {
      type: "CNAME",
      hostName: `img.${host}`,
      value: `${host}-${slug}.img.brand.brevosend.com`,
      status: false,
    },
  ]
}

/**
 * Chooses the branded subdomain prefix from config or from-email local part.
 *
 * @param config - Brevo config fields used to derive branding.
 * @returns Subdomain label without the apex domain.
 */
export function resolveBrandedSubdomain(config: {
  brandedSubdomain?: string
  fromEmail?: string
}): string | undefined {
  if (config.brandedSubdomain !== undefined) {
    const explicit = config.brandedSubdomain.trim().replace(/\.$/, "")
    return explicit.length > 0 ? explicit.toLowerCase() : undefined
  }
  const local = config.fromEmail?.split("@")[0]?.trim()
  if (local && local.length > 0 && local !== "*") {
    return local.toLowerCase()
  }
  return "mail"
}

/**
 * Best-effort DNS extraction when Zod schema validation rejects the payload.
 */
export function extractBrevoDnsRecords(payload: unknown): BrevoDnsRecord[] {
  if (!payload || typeof payload !== "object") {
    return []
  }
  const root = payload as Record<string, unknown>
  const dns = root.dns_records
  if (!dns || typeof dns !== "object") {
    return []
  }
  return toDnsRecords(dns as z.infer<typeof BrevoDnsRecordsObjectSchema>)
}

/**
 * Brevo headers.
 */
function brevoHeaders(apiKey: string): Record<string, string> {
  return {
    "api-key": apiKey,
  }
}

/**
 * Error text.
 */
function errorText(error: unknown): string {
  if (error instanceof HttpError) {
    return `${error.message}\n${error.body}`
  }
  if (error instanceof Error) {
    return error.message
  }
  return String(error)
}

/**
 * Brevo returns HTTP 401 for both bad keys and authorized-IP blocks.
 */
export function isBrevoUnrecognizedIpError(error: unknown): boolean {
  return BREVO_UNRECOGNIZED_IP_RE.test(errorText(error))
}

/**
 * Extracts a blocked client IP from a Brevo authorised-IP error message.
 *
 * @param error - Thrown HTTP or Error value from the Brevo API.
 * @returns IPv4 string when present.
 */
export function extractBrevoBlockedIp(error: unknown): string | undefined {
  const match = errorText(error).match(BREVO_UNRECOGNIZED_IP_RE)
  return match?.[1]
}

/**
 * Returns true when an error indicates Brevo API authentication failure.
 *
 * @param error - Unknown thrown value.
 */
export function isBrevoAuthError(error: unknown): boolean {
  if (error instanceof HttpError) {
    return error.status === 401
  }
  return error instanceof Error && /401|unauthorized|Key not found/i.test(error.message)
}

/**
 * Rewrites Brevo 401s so IP allowlisting is not mistaken for a bad API key.
 */
export function rewriteBrevoAuthError(error: unknown): Error {
  const base = error instanceof Error ? error : new Error(String(error))
  if (isBrevoUnrecognizedIpError(error)) {
    const ip = extractBrevoBlockedIp(error)
    return new Error(
      `${base.message} — Brevo is blocking this machine's IP`
      + (ip ? ` (${ip})` : "")
      + `. Add it under Authorised IPs at ${BREVO_AUTHORIZED_IPS_URL}`
      + ", then re-run. This is not an invalid API key.",
    )
  }
  return new Error(
    `${base.message} — Brevo API key is invalid or revoked.`
    + " Create a new key under SMTP & API → API keys"
    + " (not the SMTP login/password pair).",
  )
}

/**
 * On Brevo authorised-IP blocks, open the allowlist page and retry after confirmation.
 */
export async function withBrevoAuthRetry<T>(
  operation: () => Promise<T>,
  options: { maxAttempts?: number } = {},
): Promise<T> {
  const maxAttempts = options.maxAttempts ?? 3
  let lastError: unknown

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await operation()
    } catch (error) {
      lastError = error
      if (!isBrevoUnrecognizedIpError(error)) {
        if (isBrevoAuthError(error)) {
          throw rewriteBrevoAuthError(error)
        }
        throw error
      }

      const ip = extractBrevoBlockedIp(error)
      logger.warn(
        `Brevo blocked this machine's IP${ip ? ` (${ip})` : ""}.`
        + ` Open ${BREVO_AUTHORIZED_IPS_URL}, add that address, save, then confirm to retry.`,
      )

      if (!process.stdin.isTTY || attempt === maxAttempts) {
        throw rewriteBrevoAuthError(error)
      }

      openBrowser(BREVO_AUTHORIZED_IPS_URL)
      const { confirm, isCancel } = await import("@clack/prompts")
      const ready = await confirm({
        message: ip
          ? `Added ${ip} at Brevo Authorised IPs? Confirm to retry the API call.`
          : "Added this machine's IP at Brevo Authorised IPs? Confirm to retry the API call.",
        initialValue: true,
      })
      if (isCancel(ready) || !ready) {
        throw rewriteBrevoAuthError(error)
      }
      logger.info("Retrying Brevo API after authorised IP update…")
    }
  }

  throw rewriteBrevoAuthError(lastError)
}

/**
 * Returns whether duplicate error.
 */
function isDuplicateError(error: unknown): boolean {
  if (!(error instanceof HttpError)) {
    return error instanceof Error && /already exists|duplicate_parameter/i.test(error.message)
  }
  return /already exists|duplicate_parameter/i.test(error.body) || /already exists|duplicate_parameter/i.test(error.message)
}

/**
 * Returns whether not found error.
 */
function isNotFoundError(error: unknown): boolean {
  return error instanceof HttpError && error.status === 404 && !isDuplicateError(error)
}

/**
 * Brevo email adapter — unlimited custom domains under one account.
 */
export class BrevoAdapter implements ServiceAdapter<BrevoAdapterConfig, BrevoSecrets> {
  readonly id = "brevo"
  readonly name = "Brevo"
  readonly category = "email" as const
  readonly packages = ["@getbrevo/brevo"]
  readonly promptTokenBeforeOptions = true

  async promptOptions(context?: PromptOptionsContext): Promise<BrevoAdapterConfig> {
    const { confirm, isCancel, text } = await import("@clack/prompts")
    const domainResult = await text({
      message: "Domain to onboard in Brevo (unlimited domains per account)",
      placeholder: "example.com",
      validate: (v) => (v && v.length > 0 ? undefined : "Required"),
    })
    if (typeof domainResult !== "string") {
      throw new Error("Cancelled")
    }
    const domain = domainResult.trim().toLowerCase()

    const reused = await this.promptReuseExistingDomain(domain, context?.masterToken)
    if (reused) {
      return reused
    }

    const fromEmail = await text({
      message: "Default from email (optional — created as a Brevo sender if provided)",
      placeholder: `hello@${domain}`,
    })
    const fromName = await text({
      message: "Default from name",
      initialValue: "Bootstrap",
    })
    const testEmail = await text({
      message: "Test email recipient (optional)",
      placeholder: "you@example.com",
    })
    const applyDnsViaCloudflare = await confirm({
      message: "Apply Brevo DNS via Cloudflare API token (Zone:Read + DNS:Edit)?",
      initialValue: true,
    })
    if (isCancel(applyDnsViaCloudflare)) {
      throw new Error("Cancelled")
    }
    const defaultPrefix = typeof fromEmail === "string" && fromEmail.includes("@")
      ? fromEmail.split("@")[0]
      : "mail"
    const brandedSubdomain = await text({
      message: "Branded subdomain prefix (tracking/image CNAMEs; empty to skip)",
      initialValue: defaultPrefix,
      placeholder: "mail",
    })
    if (isCancel(brandedSubdomain)) {
      throw new Error("Cancelled")
    }

    return {
      enabled: true,
      mode: "create",
      domain,
      fromEmail: typeof fromEmail === "string" && fromEmail.includes("@")
        ? fromEmail
        : undefined,
      fromName: typeof fromName === "string" && fromName.length > 0
        ? fromName
        : "Bootstrap",
      testEmail: typeof testEmail === "string" && testEmail.includes("@")
        ? testEmail
        : undefined,
      applyDnsViaCloudflare: Boolean(applyDnsViaCloudflare),
      brandedSubdomain: typeof brandedSubdomain === "string" ? brandedSubdomain : undefined,
    }
  }

  /**
   * When the domain is already configured in Brevo, confirm reuse and skip DNS prompts.
   */
  async promptReuseExistingDomain(
    domain: string,
    masterToken: string | undefined,
  ): Promise<BrevoAdapterConfig | undefined> {
    let apiKey = masterToken?.trim()
    if (!apiKey?.startsWith("xkeysib-")) {
      const { isCancel, password } = await import("@clack/prompts")
      const entered = await password({
        message: "Brevo API key (needed to check whether this domain is already configured)",
        validate: (value) => (
          value && value.trim().startsWith("xkeysib-")
            ? undefined
            : "Required — use an API key starting with xkeysib-"
        ),
      })
      if (isCancel(entered) || typeof entered !== "string") {
        throw new Error("Cancelled")
      }
      apiKey = entered.trim()
    }

    const { spinner } = await import("@clack/prompts")
    const check = spinner()
    check.start(`Checking Brevo for domain "${domain}"…`)

    try {
      const status = await withBrevoAuthRetry(
        () => this.lookupDomainStatus(domain, apiKey),
      )
      if (!status.exists) {
        check.stop(`Brevo domain "${domain}" is not onboarded yet`)
        logger.info(`Continuing with full Brevo domain setup for "${domain}"`)
        return undefined
      }

      if (!isBrevoDomainConfigured(status)) {
        check.stop(
          `Brevo domain "${domain}" exists but is not verified/authenticated yet`,
        )
        logger.info("Continuing DNS setup for that domain")
        return undefined
      }

      check.stop(
        `Found Brevo domain "${domain}"`
        + ` (authenticated=${Boolean(status.authenticated)}, verified=${Boolean(status.verified)})`,
      )

      const { confirm, isCancel } = await import("@clack/prompts")
      const reuse = await confirm({
        message: `Domain "${domain}" is already configured in Brevo. Configure this project with it?`,
        initialValue: true,
      })
      if (isCancel(reuse)) {
        throw new Error("Cancelled")
      }
      if (!reuse) {
        return undefined
      }

      const sender = await this.findPreferredSender(domain, apiKey)
      const fromEmail = sender?.email?.trim() || `hello@${domain}`
      const fromName = sender?.name?.trim() || "Bootstrap"
      logger.success(
        `Using existing Brevo domain ${domain}`
        + (sender?.email ? ` (sender ${fromEmail})` : ""),
      )

      return {
        enabled: true,
        mode: "existing",
        domain,
        fromEmail,
        fromName,
        applyDnsViaCloudflare: false,
        brandedSubdomain: "",
      }
    } catch (error) {
      check.stop(`Could not verify Brevo domain "${domain}"`)
      if (error instanceof Error && error.message === "Cancelled") {
        throw error
      }
      if (isBrevoAuthError(error) || isBrevoUnrecognizedIpError(error)) {
        throw rewriteBrevoAuthError(error)
      }
      logger.warn(
        `Could not verify existing Brevo domain "${domain}": `
        + `${error instanceof Error ? error.message : String(error)}`,
      )
      return undefined
    }
  }

  /**
   * Resolves whether a domain already exists in Brevo and its auth flags.
   * Prefers GET /senders/domains/{domain} so pagination cannot hide the domain.
   */
  async lookupDomainStatus(
    domain: string,
    apiKey: string,
  ): Promise<{
    exists: boolean
    authenticated: boolean
    verified: boolean
    domainName: string
  }> {
    const detail = await this.getDomainConfig(domain, apiKey, { rethrowAuthErrors: true })
    if (detail) {
      return {
        exists: true,
        authenticated: coerceBrevoFlag(detail.authenticated),
        verified: coerceBrevoFlag(detail.verified),
        domainName: detail.domain ?? detail.domain_name ?? domain,
      }
    }

    const existing = await this.findExistingDomain(domain, apiKey)
    if (!existing) {
      return {
        exists: false,
        authenticated: false,
        verified: false,
        domainName: domain,
      }
    }

    return {
      exists: true,
      authenticated: coerceBrevoFlag(existing.authenticated),
      verified: coerceBrevoFlag(existing.verified),
      domainName: existing.domain_name,
    }
  }

  async provision(
    config: BrevoAdapterConfig,
    masterToken: string,
  ): Promise<BrevoSecrets> {
    const apiKey = masterToken.trim()
    if (!apiKey.startsWith("xkeysib-")) {
      throw new Error(
        "Brevo rejected this key format. Use an API key from"
        + " https://app.brevo.com/settings/keys/api (starts with xkeysib-)."
        + " SMTP keys / partner keys are not valid for the REST API.",
      )
    }

    if (config.mode === "existing") {
      return this.provisionExisting(config, apiKey)
    }

    logger.info(`Onboarding Brevo domain "${config.domain}"…`)

    const created = await withBrevoAuthRetry(
      () => this.upsertDomain(config.domain, apiKey),
    )

    let dnsRecords = toDnsRecords(created.dns_records)
    let verified = false
    let authenticated = false

    try {
      const detail = await this.getDomainConfig(config.domain, apiKey)
      if (detail) {
        verified = Boolean(detail.verified)
        authenticated = Boolean(detail.authenticated)
        const refreshed = toDnsRecords(detail.dns_records)
        if (refreshed.length > 0) {
          dnsRecords = refreshed
        }
      }
    } catch (error) {
      logger.debug(
        `Could not refresh Brevo domain configuration yet: ${error instanceof Error ? error.message : String(error)}`,
      )
    }

    if (!authenticated) {
      authenticated = await this.authenticateIfDnsPresent(config.domain, apiKey)
      if (authenticated) {
        const detail = await this.getDomainConfig(config.domain, apiKey)
        if (detail) {
          verified = Boolean(detail.verified) || verified
          const refreshed = toDnsRecords(detail.dns_records)
          if (refreshed.length > 0) {
            dnsRecords = refreshed
          }
        }
      }
    } else {
      logger.success(`Brevo domain ${config.domain} is already authenticated`)
    }

    const brandingPrefix = resolveBrandedSubdomain(config)
    if (brandingPrefix) {
      logger.info(`Including Brevo branded subdomain records for ${brandingPrefix}.${config.domain}`)
      dnsRecords = mergeDnsRecords(
        dnsRecords,
        buildBrevoBrandingRecords(created.domain_name, brandingPrefix),
      )
    }

    let cloudflareApiToken: string | undefined
    let dnsAppliedViaCloudflare = false

    if (dnsRecords.length > 0 && config.applyDnsViaCloudflare !== false) {
      try {
        cloudflareApiToken = await promptCloudflareApiToken(config.cloudflareApiToken)
        if (cloudflareApiToken) {
          const cfResult = await upsertCloudflareDnsRecords(
            cloudflareApiToken,
            created.domain_name,
            dnsRecords,
          )
          if (cfResult.applied) {
            dnsAppliedViaCloudflare = true
            logger.success(cfResult.details)
          } else {
            logger.warn(cfResult.details)
          }
        }

        if (dnsAppliedViaCloudflare && !authenticated) {
          authenticated = await this.authenticateIfDnsPresent(config.domain, apiKey)
          if (authenticated) {
            const detail = await this.getDomainConfig(config.domain, apiKey)
            if (detail) {
              verified = Boolean(detail.verified) || verified
              const refreshed = toDnsRecords(detail.dns_records)
              if (refreshed.length > 0) {
                dnsRecords = refreshed
              }
            }
          } else {
            logger.info("Cloudflare DNS written; Brevo authentication may need a minute to propagate")
          }
          if (brandingPrefix) {
            dnsRecords = mergeDnsRecords(
              dnsRecords,
              buildBrevoBrandingRecords(created.domain_name, brandingPrefix),
            )
          }
        }
      } catch (error) {
        logger.warn(
          `Cloudflare DNS apply failed: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }

    if (authenticated) {
      logger.info(`Brevo DNS for ${created.domain_name} is already in place; skipping copy/paste output`)
    } else if (!dnsAppliedViaCloudflare) {
      if (dnsRecords.length === 0) {
        logger.warn(
          "Brevo returned no parseable DNS records from the domain config API; check the dashboard if records are missing below",
        )
      }
      const dnsInstructions = formatBrevoDnsInstructions(created.domain_name, dnsRecords)
      console.log("")
      console.log(dnsInstructions)
      console.log("")
    }

    const fromEmail = config.fromEmail
    const senderId = fromEmail
      ? await this.upsertSender(fromEmail, config.fromName, apiKey)
      : undefined

    logger.success(`Brevo domain onboarded: ${created.domain_name}`)

    return {
      apiKey,
      domainId: String(created.id),
      domainName: created.domain_name,
      authenticated,
      verified,
      dnsRecords,
      senderId,
      fromEmail: fromEmail ?? `hello@${config.domain}`,
      cloudflareApiToken,
      dnsAppliedViaCloudflare,
    }
  }

  /**
   * Reuses an already-authenticated Brevo domain and wires project secrets only.
   */
  private async provisionExisting(
    config: BrevoAdapterConfig,
    apiKey: string,
  ): Promise<BrevoSecrets> {
    logger.info(`Using existing Brevo domain "${config.domain}"…`)

    const created = await withBrevoAuthRetry(
      () => this.upsertDomain(config.domain, apiKey),
    )
    const detail = await this.getDomainConfig(config.domain, apiKey)
    const authenticated = coerceBrevoFlag(detail?.authenticated)
    const verified = coerceBrevoFlag(detail?.verified)
    if (!isBrevoDomainConfigured({ exists: Boolean(detail), authenticated, verified })) {
      throw new Error(
        `Brevo domain "${config.domain}" is not verified/authenticated yet.`
        + " Re-run in create mode to finish DNS, or authenticate it in the Brevo dashboard.",
      )
    }

    const dnsRecords = toDnsRecords(detail?.dns_records ?? created.dns_records)
    const fromEmail = config.fromEmail ?? `hello@${config.domain}`
    const senderId = await this.upsertSender(fromEmail, config.fromName, apiKey)

    logger.success(`Brevo already configured for ${created.domain_name}; wiring this project`)

    return {
      apiKey,
      domainId: String(created.id),
      domainName: created.domain_name,
      authenticated,
      verified,
      dnsRecords,
      senderId,
      fromEmail,
      dnsAppliedViaCloudflare: false,
    }
  }

  private async upsertDomain(
    domain: string,
    apiKey: string,
  ): Promise<z.infer<typeof BrevoCreateDomainSchema>> {
    const existing = await this.findExistingDomain(domain, apiKey)
    if (existing) {
      logger.info(`Brevo domain "${domain}" already exists; reusing it`)
      const detail = await this.getDomainConfig(domain, apiKey)
      return {
        id: existing.id,
        domain_name: existing.domain_name,
        dns_records: detail?.dns_records,
      }
    }

    try {
      return await fetchJson<z.infer<typeof BrevoCreateDomainSchema>>(
        "https://api.brevo.com/v3/senders/domains",
        {
          method: "POST",
          headers: brevoHeaders(apiKey),
          body: {
            name: domain,
          },
          schema: BrevoCreateDomainSchema,
        },
      )
    } catch (error) {
      if (isBrevoAuthError(error)) {
        throw rewriteBrevoAuthError(error)
      }
      if (isDuplicateError(error)) {
        logger.info(`Brevo domain "${domain}" already exists; fetching existing config`)
        const listed = await this.findExistingDomain(domain, apiKey)
        const detail = await this.getDomainConfig(domain, apiKey)
        return {
          id: listed?.id ?? domain,
          domain_name: listed?.domain_name ?? domain,
          dns_records: detail?.dns_records,
        }
      }
      throw error
    }
  }

  private async findExistingDomain(
    domain: string,
    apiKey: string,
  ): Promise<{
    id: string | number
    domain_name: string
    authenticated?: boolean
    verified?: boolean
  } | undefined> {
    try {
      const raw = await fetchJson<unknown>(
        "https://api.brevo.com/v3/senders/domains",
        {
          headers: brevoHeaders(apiKey),
        },
      )
      const parsed = BrevoDomainsListSchema.safeParse(raw)
      const domains = parsed.success
        ? parsed.data.domains
        : extractBrevoDomainList(raw)
      if (!parsed.success) {
        logger.warn("Brevo domains list schema mismatch; matching domain best-effort")
      }
      const normalized = domain.trim().toLowerCase()
      const match = domains.find((item) => item.domain_name.trim().toLowerCase() === normalized)
      if (!match) {
        return undefined
      }
      return {
        id: match.id ?? match.domain_name,
        domain_name: match.domain_name,
        authenticated: match.authenticated,
        verified: match.verified,
      }
    } catch (error) {
      if (isBrevoAuthError(error) || isBrevoUnrecognizedIpError(error)) {
        throw error
      }
      if (isNotFoundError(error)) {
        return undefined
      }
      logger.debug(
        `Could not list Brevo domains: ${error instanceof Error ? error.message : String(error)}`,
      )
      return undefined
    }
  }

  private async getDomainConfig(
    domain: string,
    apiKey: string,
    options: { rethrowAuthErrors?: boolean } = {},
  ): Promise<z.infer<typeof BrevoDomainConfigSchema> | undefined> {
    try {
      const raw = await fetchJson<unknown>(
        `https://api.brevo.com/v3/senders/domains/${encodeURIComponent(domain)}`,
        {
          headers: brevoHeaders(apiKey),
        },
      )
      const parsed = BrevoDomainConfigSchema.safeParse(raw)
      if (parsed.success) {
        return parsed.data
      }
      logger.warn(
        `Brevo domain config schema mismatch for ${domain}; extracting DNS records best-effort`,
      )
      const dnsRecords = extractBrevoDnsRecords(raw)
      if (dnsRecords.length === 0 && raw && typeof raw === "object") {
        logger.debug(
          `Raw Brevo domain keys: ${Object.keys(raw as Record<string, unknown>).join(", ")}`,
        )
      }
      const root = raw && typeof raw === "object"
        ? raw as Record<string, unknown>
        : {}
      return {
        domain: typeof root.domain === "string" ? root.domain : domain,
        verified: coerceBrevoFlag(root.verified),
        authenticated: coerceBrevoFlag(root.authenticated),
        dns_records: root.dns_records as z.infer<typeof BrevoDnsRecordsObjectSchema> | undefined,
      }
    } catch (error) {
      if (options.rethrowAuthErrors && (
        isBrevoAuthError(error) || isBrevoUnrecognizedIpError(error)
      )) {
        throw error
      }
      if (isNotFoundError(error)) {
        return undefined
      }
      logger.debug(
        `Could not fetch Brevo domain config for ${domain}: ${error instanceof Error ? error.message : String(error)}`,
      )
      return undefined
    }
  }

  /**
   * Uses Brevo's authenticate endpoint as a DNS-exists check.
   * Success means records are already live; failure means they still need to be added.
   */
  private async authenticateIfDnsPresent(
    domain: string,
    apiKey: string,
  ): Promise<boolean> {
    try {
      await fetchJson(
        `https://api.brevo.com/v3/senders/domains/${encodeURIComponent(domain)}/authenticate`,
        {
          method: "PUT",
          headers: brevoHeaders(apiKey),
        },
      )
      logger.success(`Authenticated Brevo domain ${domain}`)
      return true
    } catch (error) {
      logger.info(
        `Brevo DNS for ${domain} is not live yet (${error instanceof Error ? error.message : String(error)})`,
      )
      return false
    }
  }

  private async upsertSender(
    fromEmail: string,
    fromName: string,
    apiKey: string,
  ): Promise<string | undefined> {
    const existing = await this.findExistingSender(fromEmail, apiKey)
    if (existing) {
      logger.success(`Using existing Brevo sender ${fromEmail} (${existing.id})`)
      return String(existing.id)
    }

    try {
      const sender = await fetchJson<z.infer<typeof BrevoSenderSchema>>(
        "https://api.brevo.com/v3/senders",
        {
          method: "POST",
          headers: brevoHeaders(apiKey),
          body: {
            name: fromName,
            email: fromEmail,
          },
          schema: BrevoSenderSchema,
        },
      )
      logger.success(`Created Brevo sender ${fromEmail}`)
      return String(sender.id)
    } catch (error) {
      if (isDuplicateError(error)) {
        const reused = await this.findExistingSender(fromEmail, apiKey)
        if (reused) {
          logger.success(`Using existing Brevo sender ${fromEmail} (${reused.id})`)
          return String(reused.id)
        }
      }
      logger.warn(
        `Brevo sender ${fromEmail} could not be created: ${error instanceof Error ? error.message : String(error)}`,
      )
      return undefined
    }
  }

  private async findPreferredSender(
    domain: string,
    apiKey: string,
  ): Promise<z.infer<typeof BrevoSenderSchema> | undefined> {
    try {
      const list = await fetchJson<z.infer<typeof BrevoSendersListSchema>>(
        `https://api.brevo.com/v3/senders?domain=${encodeURIComponent(domain)}`,
        {
          headers: brevoHeaders(apiKey),
          schema: BrevoSendersListSchema,
        },
      )
      const normalizedDomain = domain.trim().toLowerCase()
      const matching = list.senders.filter((sender) => {
        const email = sender.email?.trim().toLowerCase()
        return Boolean(email?.endsWith(`@${normalizedDomain}`))
      })
      return matching.find((sender) => sender.active !== false) ?? matching[0]
    } catch (error) {
      logger.debug(
        `Could not list Brevo senders for ${domain}: `
        + `${error instanceof Error ? error.message : String(error)}`,
      )
      return undefined
    }
  }

  private async findExistingSender(
    fromEmail: string,
    apiKey: string,
  ): Promise<z.infer<typeof BrevoSenderSchema> | undefined> {
    try {
      const list = await fetchJson<z.infer<typeof BrevoSendersListSchema>>(
        `https://api.brevo.com/v3/senders?domain=${encodeURIComponent(fromEmail.split("@")[1] ?? "")}`,
        {
          headers: brevoHeaders(apiKey),
          schema: BrevoSendersListSchema,
        },
      )
      const normalized = fromEmail.trim().toLowerCase()
      return list.senders.find((sender) => sender.email?.trim().toLowerCase() === normalized)
    } catch {
      return undefined
    }
  }

  async injectCode(
    targetDir: string,
    secrets: BrevoSecrets,
    config: BrevoAdapterConfig,
  ): Promise<void> {
    upsertEnvVars(targetDir, {
      BREVO_API_KEY: secrets.apiKey,
      BREVO_DOMAIN: secrets.domainName,
      BREVO_FROM_EMAIL: secrets.fromEmail ?? `hello@${secrets.domainName}`,
      BREVO_FROM_NAME: config.fromName,
      ...(config.testEmail ? { BREVO_TEST_EMAIL: config.testEmail } : {}),
      ...(secrets.senderId ? { BREVO_SENDER_ID: secrets.senderId } : {}),
    })

    writeBoilerplate(
      targetDir,
      "config/brevo-domain.json",
      `${JSON.stringify({
        provider: "brevo",
        domainId: secrets.domainId,
        domain: secrets.domainName,
        verified: secrets.verified,
        authenticated: secrets.authenticated,
        fromEmail: secrets.fromEmail,
        senderId: secrets.senderId,
        dnsRecords: secrets.dnsRecords,
        dashboardUrl: "https://app.brevo.com/senders/domains",
        nextSteps: secrets.authenticated
          ? ["Send a test email"]
          : secrets.dnsAppliedViaCloudflare
            ? ["Wait for DNS to propagate, then re-run to authenticate"]
            : [
              "Add the DNS records below at your DNS provider",
              "Re-run bootstrap-cli after DNS propagates to authenticate",
              "Send a test email once authenticated",
            ],
      }, null, 2)}\n`,
      true,
    )

    writeBoilerplate(
      targetDir,
      "lib/brevo.ts",
      `import { BrevoClient } from "@getbrevo/brevo"

export function createBrevoClient(): BrevoClient {
  const apiKey = process.env.BREVO_API_KEY
  if (!apiKey) {
    throw new Error("BREVO_API_KEY is not set")
  }
  return new BrevoClient({ apiKey })
}

export const brevo = createBrevoClient()

export async function sendBootstrapEmail(to: string): Promise<string | undefined> {
  const result = await brevo.transactionalEmails.sendTransacEmail({
    sender: {
      name: process.env.BREVO_FROM_NAME ?? "Bootstrap",
      email: process.env.BREVO_FROM_EMAIL!,
    },
    to: [{ email: to }],
    subject: "Bootstrap CLI test",
    htmlContent: "<p>Your Brevo integration is working.</p>",
  })
  return result.messageId
}
`,
    )

    writeBoilerplate(
      targetDir,
      "lib/brevo-dns.md",
      secrets.dnsAppliedViaCloudflare
        ? `# Brevo domain DNS setup

Records were applied via the Cloudflare API for \`${secrets.domainName}\`.

If Brevo authentication is still pending, wait a minute for DNS to propagate and re-run bootstrap-cli.

Config snapshot: \`config/brevo-domain.json\`
`
        : `# Brevo domain DNS setup

\`\`\`text
${formatBrevoDnsInstructions(secrets.domainName, secrets.dnsRecords)}
\`\`\`

Config snapshot: \`config/brevo-domain.json\`
`,
      true,
    )
  }

  async validate(
    secrets: BrevoSecrets,
    config: BrevoAdapterConfig,
  ): Promise<ValidationResult> {
    try {
      const domain = await this.getDomainConfig(secrets.domainName, secrets.apiKey)
      if (!domain) {
        return {
          success: false,
          details: `Could not load Brevo domain configuration for ${secrets.domainName}`,
        }
      }

      const to = config.testEmail
      if (!to) {
        return {
          success: true,
          details: `Domain ${secrets.domainName} reachable (verified=${Boolean(domain.verified)}, authenticated=${Boolean(domain.authenticated)}); skipped send (no testEmail)`,
        }
      }

      if (!domain.authenticated && !secrets.authenticated) {
        return {
          success: true,
          details: `Domain onboarded; authentication pending DNS. Skipped send to ${to}`,
        }
      }

      const result = await fetchJson<{ messageId?: string }>(
        "https://api.brevo.com/v3/smtp/email",
        {
          method: "POST",
          headers: brevoHeaders(secrets.apiKey),
          body: {
            sender: {
              name: config.fromName,
              email: secrets.fromEmail ?? `hello@${secrets.domainName}`,
            },
            to: [{ email: to }],
            subject: "bootstrap-cli test email",
            htmlContent: "<p>Synthetic test from @crossingcontour/bootstrap-cli (Brevo)</p>",
          },
        },
      )

      return {
        success: true,
        details: `Sent test email ${result.messageId ?? "(ok)"} to ${to}`,
      }
    } catch (error) {
      return {
        success: false,
        details: error instanceof Error ? error.message : String(error),
      }
    }
  }

  async getWalkthroughData(
    secrets: BrevoSecrets,
    _config: BrevoAdapterConfig,
  ): Promise<WalkthroughData> {
    const domain = await this.getDomainConfig(secrets.domainName, secrets.apiKey)
    if (!domain) {
      throw new Error(`Could not load Brevo domain configuration for ${secrets.domainName}`)
    }

    const dns = toDnsRecords(domain.dns_records)

    return {
      resourceName: secrets.domainName,
      dashboardUrl: "https://app.brevo.com/senders/domains",
      liveStatus: {
        domainId: secrets.domainId,
        verified: domain.verified ?? secrets.verified,
        authenticated: domain.authenticated ?? secrets.authenticated,
        dnsConfigured: dns.filter((r) => r.status).length,
        dnsTotal: dns.length,
        fromEmail: secrets.fromEmail,
        senderId: secrets.senderId ?? "n/a",
      },
    }
  }
}

/**
 * Registered ServiceAdapter for Brevo transactional email.
 */
export const brevoAdapter = new BrevoAdapter()
