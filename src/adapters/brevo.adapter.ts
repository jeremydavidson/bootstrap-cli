import { z } from "zod"

import type {
  ValidationResult,
  WalkthroughData,
} from "../config/schema.js"
import { writeBoilerplate } from "../engine/ast.js"
import {
  existingCloudflareApiToken,
  openBrowser,
  upsertCloudflareDnsRecords,
} from "../engine/cloudflare-dns.js"
import { upsertEnvVars } from "../engine/env.js"
import { fetchJson, HttpError } from "../engine/http.js"
import { logger } from "../ui/logger.js"
import type { ServiceAdapter } from "./base.js"

export const BrevoAdapterConfigSchema = z.object({
  enabled: z.boolean().default(true),
  domain: z.string().min(1),
  fromEmail: z.string().email().optional(),
  fromName: z.string().min(1).default("Bootstrap"),
  testEmail: z.string().email().optional(),
  /**
   * When true, authenticate immediately if the silent DNS check was skipped.
   * The CLI always tries authenticate once to detect existing DNS and will not prompt again.
   */
  attemptAuthenticate: z.boolean().optional(),
  applyDnsViaCloudflare: z.boolean().default(true),
  cloudflareApiToken: z.string().min(1).optional(),
  brandedSubdomain: z.string().optional(),
})

export type BrevoAdapterConfig = z.infer<typeof BrevoAdapterConfigSchema>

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

const BrevoDnsRecordSchema = z.object({
  host_name: z.union([z.string(), z.null()]).optional().transform((v) => v ?? ""),
  type: z.union([z.string(), z.number()]).transform((v) => String(v)),
  value: z.union([z.string(), z.number()]).transform((v) => String(v)),
  status: z.union([z.boolean(), z.number(), z.null()]).optional()
    .transform((v) => Boolean(v)),
}).passthrough()

const BrevoDnsRecordsObjectSchema = z.object({
  brevo_code: z.union([BrevoDnsRecordSchema, z.null()]).optional(),
  dkim_record: z.union([BrevoDnsRecordSchema, z.null()]).optional(),
  dkim1Record: z.union([BrevoDnsRecordSchema, z.null()]).optional(),
  dkim2Record: z.union([BrevoDnsRecordSchema, z.null()]).optional(),
  dmarc_record: z.union([BrevoDnsRecordSchema, z.null()]).optional(),
}).passthrough()

const BrevoCreateDomainSchema = z.object({
  id: z.union([z.string(), z.number()]),
  domain_name: z.string(),
  message: z.string().optional(),
  domain_provider: z.string().optional(),
  dns_records: BrevoDnsRecordsObjectSchema.optional(),
}).passthrough()

const BrevoDomainConfigSchema = z.object({
  domain: z.string().optional(),
  domain_name: z.string().optional(),
  verified: z.boolean().optional(),
  authenticated: z.boolean().optional(),
  dns_records: BrevoDnsRecordsObjectSchema.optional(),
}).passthrough()

const BrevoSenderSchema = z.object({
  id: z.union([z.string(), z.number()]),
  email: z.string().optional(),
  name: z.string().optional(),
  active: z.boolean().optional(),
})

const BrevoSendersListSchema = z.object({
  senders: z.array(BrevoSenderSchema).default([]),
})

const BrevoDomainsListSchema = z.object({
  domains: z.array(z.object({
    id: z.union([z.string(), z.number()]),
    domain_name: z.string(),
    authenticated: z.boolean().optional(),
    verified: z.boolean().optional(),
  })).default([]),
})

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

function dnsRecordKey(record: BrevoDnsRecord): string {
  const host = record.hostName.trim().replace(/\.$/, "").toLowerCase() || "@"
  return `${record.type.toUpperCase()}:${host}`
}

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
 * (gatebooker.com → gatebooker-com).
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

export const CLOUDFLARE_DOMAIN_CONNECT_APPLY_URL =
  "https://dash.cloudflare.com/domainconnect/v2/domainTemplates/providers/brevo.com/services/domain-authentication/apply"

/**
 * Builds Cloudflare Domain Connect apply URL for Brevo's signed template.
 * The public Brevo API does not return a `sig`; Cloudflare still shows the
 * one-time "Authorize DNS records from Brevo" page from these template variables.
 * `verfication_code` matches Brevo's Domain Connect template spelling.
 */
export function buildBrevoCloudflareDomainConnectUrl(
  domain: string,
  records: BrevoDnsRecord[],
): string {
  const zone = domain.trim().toLowerCase()
  const params = new URLSearchParams()
  params.set("domain", zone)
  params.set("host", "")
  const groups: string[] = []

  const relative = (record: BrevoDnsRecord): string => normalizeDnsHost(record.hostName, zone)
  const txt = records.filter((record) => record.type.toUpperCase() === "TXT")
  const cname = records.filter((record) => record.type.toUpperCase() === "CNAME")

  const code = txt.find((record) => {
    const host = relative(record)
    return (host === "@" || host === "") && /brevo-code/i.test(record.value)
  })
  if (code) {
    params.set("verfication_code", code.value)
    groups.push("code")
  }

  const dmarc = txt.find((record) => relative(record).replace(/\.$/, "") === "_dmarc")
  if (dmarc) {
    params.set("dmarc_value", dmarc.value)
    groups.push("dmarc")
  }

  const dkimCnames = cname
    .filter((record) => /_domainkey$/i.test(relative(record)))
    .sort((left, right) => relative(left).localeCompare(relative(right)))
  if (dkimCnames[0]) {
    params.set("dkim_selector", relative(dkimCnames[0]).replace(/\._domainkey$/i, ""))
    params.set("dkimcname", dkimCnames[0].value.replace(/\.$/, ""))
    groups.push("dkim")
  }
  if (dkimCnames[1]) {
    params.set("dkim_selector2", relative(dkimCnames[1]).replace(/\._domainkey$/i, ""))
    params.set("dkimcname2", dkimCnames[1].value.replace(/\.$/, ""))
  }

  const brand = cname.find((record) => {
    const host = relative(record)
    return host !== "@"
      && !host.includes("_domainkey")
      && !host.startsWith("r.")
      && !host.startsWith("img.")
      && !host.includes(".")
  })
  const redirect = cname.find((record) => relative(record).startsWith("r."))
  const image = cname.find((record) => relative(record).startsWith("img."))
  if (brand) {
    params.set("brand_host", relative(brand))
    params.set("brand_value", brand.value.replace(/\.$/, ""))
    groups.push("brand")
  }
  if (redirect) {
    params.set("r_host", relative(redirect))
    params.set("r_value", redirect.value.replace(/\.$/, ""))
    groups.push("r")
  }
  if (image) {
    params.set("img_host", relative(image))
    params.set("img_value", image.value.replace(/\.$/, ""))
    groups.push("img")
  }

  params.set("groupId", groups.join(","))
  return `${CLOUDFLARE_DOMAIN_CONNECT_APPLY_URL}?${params.toString()}`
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

function brevoHeaders(apiKey: string): Record<string, string> {
  return {
    "api-key": apiKey,
  }
}

function isDuplicateError(error: unknown): boolean {
  if (!(error instanceof HttpError)) {
    return error instanceof Error && /already exists|duplicate_parameter/i.test(error.message)
  }
  return /already exists|duplicate_parameter/i.test(error.body) || /already exists|duplicate_parameter/i.test(error.message)
}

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

  async promptOptions(): Promise<BrevoAdapterConfig> {
    const { confirm, isCancel, text } = await import("@clack/prompts")
    const domain = await text({
      message: "Domain to onboard in Brevo (unlimited domains per account)",
      placeholder: "example.com",
      validate: (v) => (v && v.length > 0 ? undefined : "Required"),
    })
    if (typeof domain !== "string") {
      throw new Error("Cancelled")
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
      message: "Apply Brevo DNS in Cloudflare (opens a one-time authorize page; no ongoing access)?",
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

    logger.info(`Onboarding Brevo domain "${config.domain}"…`)

    const created = await this.upsertDomain(config.domain, apiKey)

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
        cloudflareApiToken = existingCloudflareApiToken(config.cloudflareApiToken)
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
        } else if (process.stdin.isTTY) {
          const applyUrl = buildBrevoCloudflareDomainConnectUrl(
            created.domain_name,
            dnsRecords,
          )
          logger.info("Opening Cloudflare to authorize DNS records from Brevo…")
          logger.info("This is a one-time authorization. It does not grant Brevo permission to make future changes.")
          openBrowser(applyUrl)
          const { confirm, isCancel } = await import("@clack/prompts")
          const finished = await confirm({
            message: "Finished authorizing DNS records in Cloudflare?",
            initialValue: true,
          })
          if (!isCancel(finished) && finished) {
            dnsAppliedViaCloudflare = true
            logger.success("Cloudflare Domain Connect authorization recorded")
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
      if (error instanceof Error && /401|unauthorized|Key not found/i.test(error.message)) {
        throw new Error(
          `${error.message} — Brevo API key is invalid or revoked.`
          + " Create a new key under SMTP & API → API keys"
          + " (not the SMTP login/password pair).",
        )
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
  ): Promise<{ id: string | number; domain_name: string } | undefined> {
    try {
      const list = await fetchJson<z.infer<typeof BrevoDomainsListSchema>>(
        "https://api.brevo.com/v3/senders/domains",
        {
          headers: brevoHeaders(apiKey),
          schema: BrevoDomainsListSchema,
        },
      )
      const normalized = domain.trim().toLowerCase()
      return list.domains.find((item) => item.domain_name.trim().toLowerCase() === normalized)
    } catch (error) {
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
        verified: Boolean(root.verified),
        authenticated: Boolean(root.authenticated),
        dns_records: root.dns_records as z.infer<typeof BrevoDnsRecordsObjectSchema> | undefined,
      }
    } catch (error) {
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
            htmlContent: "<p>Synthetic test from @org/bootstrap-cli (Brevo)</p>",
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

export const brevoAdapter = new BrevoAdapter()
