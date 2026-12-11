import { spawn } from "node:child_process"

import { z } from "zod"

import { logger } from "../ui/logger.js"
import { fetchJson } from "./http.js"

/**
 * Cloudflare API v4 base URL.
 */
const CLOUDFLARE_API = "https://api.cloudflare.com/client/v4"

/**
 * Cloudflare dashboard URL for creating an API token with DNS edit scope.
 */
export const CLOUDFLARE_TOKEN_CREATE_URL =
  "https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys="
  + encodeURIComponent(
    JSON.stringify([
      { key: "zone", type: "read" },
      { key: "dns", type: "edit" },
    ]),
  )
  + "&name="
  + encodeURIComponent("bootstrap-cli-brevo-dns")

/**
 * DNS record to create or update via the Cloudflare API.
 */
export interface DnsRecordInput {
  type: string
  hostName: string
  value: string
}

/**
 * Summary of Cloudflare DNS upsert operations for a domain.
 */
export interface CloudflareDnsApplyResult {
  applied: boolean
  zoneId?: string
  created: number
  updated: number
  unchanged: number
  details: string
}

/**
 * Zod schema for cloudflare envelope.
 */
const CloudflareEnvelopeSchema = z.object({
  success: z.boolean(),
  errors: z.array(z.object({
    message: z.string().optional(),
  }).passthrough()).optional(),
  result: z.unknown().optional(),
}).passthrough()

/**
 * Zod schema for cloudflare zone.
 */
const CloudflareZoneSchema = z.object({
  id: z.string(),
  name: z.string(),
})

/**
 * Zod schema for cloudflare zones result.
 */
const CloudflareZonesResultSchema = z.array(CloudflareZoneSchema)

/**
 * Zod schema for cloudflare dns record.
 */
const CloudflareDnsRecordSchema = z.object({
  id: z.string(),
  type: z.string(),
  name: z.string(),
  content: z.string(),
})

/**
 * Zod schema for cloudflare dns list.
 */
const CloudflareDnsListSchema = z.array(CloudflareDnsRecordSchema)

/**
 * Cf headers.
 */
function cfHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
  }
}

/**
 * Opens a URL in the system default browser (best effort).
 *
 * @param url - Absolute http(s) URL to open.
 */
export function openBrowser(url: string): void {
  const platform = process.platform
  if (platform === "darwin") {
    spawn("open", [url], { detached: true, stdio: "ignore" }).unref()
    return
  }
  if (platform === "win32") {
    spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore" }).unref()
    return
  }
  spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).unref()
}

/**
 * Cloudflare TXT name: relative host + zone, or the apex for "@".
 */
export function cloudflareRecordName(hostName: string, domain: string): string {
  const host = hostName.trim().replace(/\.$/, "")
  if (host === "" || host === "@" || host === domain) {
    return domain
  }
  if (host.endsWith(`.${domain}`)) {
    return host
  }
  return `${host}.${domain}`
}

/**
 * Strips surrounding quotes and whitespace from TXT record content.
 *
 * @param value - Raw TXT content from Cloudflare or Brevo.
 */
export function normalizeTxtContent(value: string): string {
  return value.trim().replace(/^"+|"+$/g, "")
}

/**
 * Cloudflare dashboard requires TXT content to be RFC 1035-quoted.
 */
export function quoteTxtContent(value: string): string {
  const inner = normalizeTxtContent(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"')
  return `"${inner}"`
}

/**
 * Normalizes a CNAME target by trimming and removing a trailing dot.
 *
 * @param value - Raw CNAME target hostname.
 */
export function normalizeCnameTarget(value: string): string {
  return value.trim().replace(/\.$/, "")
}

/**
 * Txt is quoted.
 */
function txtIsQuoted(value: string): boolean {
  const trimmed = value.trim()
  return trimmed.startsWith("\"") && trimmed.endsWith("\"") && trimmed.length >= 2
}

/**
 * Dns record body.
 */
function dnsRecordBody(
  type: string,
  name: string,
  content: string,
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    type,
    name,
    ttl: 3600,
    content: type === "TXT" ? quoteTxtContent(content) : normalizeCnameTarget(content),
  }
  if (type === "CNAME" || type === "A" || type === "AAAA") {
    body.proxied = false
  }
  return body
}

/**
 * Record purpose.
 */
function recordPurpose(content: string): "brevo" | "dmarc" | "dkim" | "other" {
  const value = normalizeTxtContent(content).toLowerCase()
  if (value.startsWith("brevo-code")) {
    return "brevo"
  }
  if (value.startsWith("v=dmarc1")) {
    return "dmarc"
  }
  if (value.includes("k=rsa") || value.startsWith("v=dkim1")) {
    return "dkim"
  }
  return "other"
}

/**
 * Cf request.
 */
async function cfRequest<T>(
  url: string,
  token: string,
  options: {
    method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"
    body?: unknown
    schema: z.ZodType<T>
  },
): Promise<T> {
  const envelope = await fetchJson<z.infer<typeof CloudflareEnvelopeSchema>>(
    url,
    {
      method: options.method,
      headers: cfHeaders(token),
      body: options.body,
      schema: CloudflareEnvelopeSchema,
    },
  )
  if (!envelope.success) {
    const message = envelope.errors?.map((error) => error.message).filter(Boolean).join("; ")
    throw new Error(message || `Cloudflare API request failed for ${url}`)
  }
  return options.schema.parse(envelope.result)
}

/**
 * Verifies a Cloudflare API token via the tokens/verify endpoint.
 *
 * @param token - Cloudflare API token.
 * @throws When the token is invalid or the API request fails.
 */
export async function verifyCloudflareToken(token: string): Promise<void> {
  await cfRequest(
    `${CLOUDFLARE_API}/user/tokens/verify`,
    token,
    { schema: z.unknown() },
  )
}

/**
 * Resolves the Cloudflare zone id for a domain or its registrable parent.
 *
 * @param token - Cloudflare API token.
 * @param domain - Apex or hostname to look up.
 * @returns Zone id when found.
 */
export async function findCloudflareZoneId(
  token: string,
  domain: string,
): Promise<string | undefined> {
  const candidates = [domain]
  const parts = domain.split(".")
  if (parts.length > 2) {
    candidates.push(parts.slice(-2).join("."))
  }
  for (const name of candidates) {
    const zones = await cfRequest(
      `${CLOUDFLARE_API}/zones?name=${encodeURIComponent(name)}`,
      token,
      { schema: CloudflareZonesResultSchema },
    )
    const match = zones.find((zone) => zone.name === name)
    if (match) {
      return match.id
    }
  }
  return undefined
}

/**
 * Creates or updates DNS records in the Cloudflare zone for a domain.
 *
 * @param token - Cloudflare API token with Zone:Read and DNS:Edit.
 * @param domain - Zone domain name.
 * @param records - Records to upsert.
 * @returns Summary of created, updated, and unchanged records.
 */
export async function upsertCloudflareDnsRecords(
  token: string,
  domain: string,
  records: DnsRecordInput[],
): Promise<CloudflareDnsApplyResult> {
  await verifyCloudflareToken(token)
  const zoneId = await findCloudflareZoneId(token, domain)
  if (!zoneId) {
    return {
      applied: false,
      created: 0,
      updated: 0,
      unchanged: 0,
      details: `No Cloudflare zone found for ${domain}`,
    }
  }

  let created = 0
  let updated = 0
  let unchanged = 0

  for (const record of records) {
    const type = record.type.toUpperCase()
    const name = cloudflareRecordName(record.hostName, domain)
    const content = type === "TXT"
      ? normalizeTxtContent(record.value)
      : normalizeCnameTarget(record.value)
    const existing = await cfRequest(
      `${CLOUDFLARE_API}/zones/${zoneId}/dns_records?type=${encodeURIComponent(type)}&name=${encodeURIComponent(name)}`,
      token,
      { schema: CloudflareDnsListSchema },
    )
    const purpose = recordPurpose(content)
    const match = type === "TXT"
      ? existing.find((item) => {
        const sameContent = normalizeTxtContent(item.content) === content
        const samePurpose = recordPurpose(item.content) === purpose
        return sameContent || (purpose !== "other" && samePurpose)
      })
      : existing[0]

    const sameValue = match
      ? type === "TXT"
        ? normalizeTxtContent(match.content) === content
        : normalizeCnameTarget(match.content) === content
      : false
    const quoteFix = type === "TXT" && match && sameValue && !txtIsQuoted(match.content)

    if (match && sameValue && !quoteFix) {
      unchanged += 1
      continue
    }

    if (match) {
      await cfRequest(
        `${CLOUDFLARE_API}/zones/${zoneId}/dns_records/${match.id}`,
        token,
        {
          method: "PATCH",
          body: dnsRecordBody(type, name, content),
          schema: CloudflareDnsRecordSchema,
        },
      )
      updated += 1
      logger.info(`Updated Cloudflare ${type} ${name}`)
      continue
    }

    await cfRequest(
      `${CLOUDFLARE_API}/zones/${zoneId}/dns_records`,
      token,
      {
        method: "POST",
        body: dnsRecordBody(type, name, content),
        schema: CloudflareDnsRecordSchema,
      },
    )
    created += 1
    logger.info(`Created Cloudflare ${type} ${name}`)
  }

  return {
    applied: true,
    zoneId,
    created,
    updated,
    unchanged,
    details: `Cloudflare DNS upserted (created ${created}, updated ${updated}, unchanged ${unchanged})`,
  }
}

/**
 * Returns a configured or environment Cloudflare token without prompting.
 */
export function existingCloudflareApiToken(configured?: string): string | undefined {
  const fromConfig = configured?.trim()
  if (fromConfig) {
    return fromConfig
  }
  const fromEnv = process.env.CLOUDFLARE_API_TOKEN?.trim()
  if (fromEnv) {
    logger.info("Using CLOUDFLARE_API_TOKEN from the environment")
    return fromEnv
  }
  return undefined
}

/**
 * Opens Cloudflare's API-token create page, then prompts for the token.
 * Does not scrape dashboard cookies or passwords.
 */
export async function promptCloudflareApiToken(
  existing?: string,
): Promise<string | undefined> {
  const configured = existing?.trim()
  if (configured) {
    return configured
  }
  const fromEnv = process.env.CLOUDFLARE_API_TOKEN?.trim()
  if (fromEnv) {
    logger.info("Using CLOUDFLARE_API_TOKEN from the environment")
    return fromEnv
  }
  if (!process.stdin.isTTY) {
    return undefined
  }

  logger.info("Opening Cloudflare to create a Zone DNS Edit API token…")
  logger.info("Log in, create the token, then paste it here. The CLI will not scrape your session.")
  openBrowser(CLOUDFLARE_TOKEN_CREATE_URL)

  const { isCancel, password } = await import("@clack/prompts")
  const token = await password({
    message: "Paste Cloudflare API token (Zone:Read + DNS:Edit)",
    validate: (value) => (value && value.trim().length > 0 ? undefined : "Required"),
  })
  if (isCancel(token) || typeof token !== "string") {
    return undefined
  }
  return token.trim()
}
