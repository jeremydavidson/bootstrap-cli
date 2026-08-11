import { z } from "zod"

import type {
  ValidationResult,
  WalkthroughData,
} from "../config/schema.js"
import { writeBoilerplate } from "../engine/ast.js"
import { upsertEnvVars } from "../engine/env.js"
import { fetchJson } from "../engine/http.js"
import { logger } from "../ui/logger.js"
import type { ServiceAdapter } from "./base.js"

export const BrevoAdapterConfigSchema = z.object({
  enabled: z.boolean().default(true),
  domain: z.string().min(1),
  fromEmail: z.string().email().optional(),
  fromName: z.string().min(1).default("Bootstrap"),
  testEmail: z.string().email().optional(),
  /**
   * When true, authenticate immediately. When false, skip.
   * When omitted in interactive runs, prompt after DNS instructions are shown.
   */
  attemptAuthenticate: z.boolean().optional(),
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
}

const BrevoDnsRecordSchema = z.object({
  host_name: z.string().optional().default(""),
  type: z.string(),
  value: z.string(),
  status: z.boolean().optional().default(false),
})

const BrevoCreateDomainSchema = z.object({
  id: z.union([z.string(), z.number()]),
  domain_name: z.string(),
  message: z.string().optional(),
  domain_provider: z.string().optional(),
  dns_records: z.object({
    brevo_code: BrevoDnsRecordSchema.optional(),
    dkim_record: BrevoDnsRecordSchema.optional(),
    dmarc_record: BrevoDnsRecordSchema.optional(),
  }).optional(),
})

const BrevoDomainConfigSchema = z.object({
  domain: z.string().optional(),
  domain_name: z.string().optional(),
  verified: z.boolean().optional(),
  authenticated: z.boolean().optional(),
  dns_records: z.object({
    brevo_code: BrevoDnsRecordSchema.optional(),
    dkim_record: BrevoDnsRecordSchema.optional(),
    dmarc_record: BrevoDnsRecordSchema.optional(),
  }).optional(),
})

const BrevoSenderSchema = z.object({
  id: z.union([z.string(), z.number()]),
})

function toDnsRecords(
  dns?: z.infer<typeof BrevoCreateDomainSchema>["dns_records"],
): BrevoDnsRecord[] {
  if (!dns) {
    return []
  }
  const records: BrevoDnsRecord[] = []
  for (const key of ["brevo_code", "dkim_record", "dmarc_record"] as const) {
    const record = dns[key]
    if (!record) {
      continue
    }
    records.push({
      type: record.type,
      hostName: record.host_name || "@",
      value: record.value,
      status: Boolean(record.status),
    })
  }
  return records
}

function brevoHeaders(apiKey: string): Record<string, string> {
  return {
    "api-key": apiKey,
  }
}

/**
 * Resolves whether to authenticate now.
 * true/false from config win; otherwise prompt interactively after DNS is shown.
 */
async function resolveAttemptAuthenticate(
  configured: boolean | undefined,
  domain: string,
): Promise<boolean> {
  if (configured === true) {
    return true
  }
  if (configured === false) {
    return false
  }
  if (!process.stdin.isTTY) {
    return false
  }

  const { confirm, isCancel } = await import("@clack/prompts")
  const attemptAuthenticate = await confirm({
    message: `DNS records for ${domain} are printed above (copy/paste into your DNS provider). Attempt domain authentication now? (requires DNS already configured)`,
    initialValue: false,
  })
  if (isCancel(attemptAuthenticate)) {
    throw new Error("Cancelled")
  }
  return Boolean(attemptAuthenticate)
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
    const { text } = await import("@clack/prompts")
    const domain = await text({
      message: "Domain to onboard in Brevo (unlimited domains per account)",
      placeholder: "example.com",
      validate: (v) => (v && v.length > 0 ? undefined : "Required"),
    })
    if (typeof domain !== "string") {
      throw new Error("Cancelled")
    }
    const fromEmail = await text({
      message: "Default from email (optional sender)",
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

    let created: z.infer<typeof BrevoCreateDomainSchema>
    try {
      created = await fetchJson<z.infer<typeof BrevoCreateDomainSchema>>(
        "https://api.brevo.com/v3/senders/domains",
        {
          method: "POST",
          headers: brevoHeaders(apiKey),
          body: {
            name: config.domain,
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
      throw error
    }

    let dnsRecords = toDnsRecords(created.dns_records)
    let verified = false
    let authenticated = false

    try {
      const detail = await fetchJson<z.infer<typeof BrevoDomainConfigSchema>>(
        `https://api.brevo.com/v3/senders/domains/${encodeURIComponent(config.domain)}`,
        {
          headers: brevoHeaders(apiKey),
          schema: BrevoDomainConfigSchema,
        },
      )
      verified = Boolean(detail.verified)
      authenticated = Boolean(detail.authenticated)
      const refreshed = toDnsRecords(detail.dns_records)
      if (refreshed.length > 0) {
        dnsRecords = refreshed
      }
    } catch {
      logger.debug("Could not refresh Brevo domain configuration yet")
    }

    const dnsInstructions = formatBrevoDnsInstructions(created.domain_name, dnsRecords)
    console.log("")
    console.log(dnsInstructions)
    console.log("")

    const shouldAuthenticate = await resolveAttemptAuthenticate(
      config.attemptAuthenticate,
      created.domain_name,
    )

    if (shouldAuthenticate) {
      try {
        await fetchJson(
          `https://api.brevo.com/v3/senders/domains/${encodeURIComponent(config.domain)}/authenticate`,
          {
            method: "PUT",
            headers: brevoHeaders(apiKey),
          },
        )
        authenticated = true
        logger.success(`Authenticated Brevo domain ${config.domain}`)
      } catch (error) {
        logger.warn(
          `Brevo authenticate deferred (add DNS first): ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
      }
    }

    let senderId: string | undefined
    const fromEmail = config.fromEmail ?? `hello@${config.domain}`
    try {
      const sender = await fetchJson<z.infer<typeof BrevoSenderSchema>>(
        "https://api.brevo.com/v3/senders",
        {
          method: "POST",
          headers: brevoHeaders(apiKey),
          body: {
            name: config.fromName,
            email: fromEmail,
          },
          schema: BrevoSenderSchema,
        },
      )
      senderId = String(sender.id)
      logger.success(`Created Brevo sender ${fromEmail}`)
    } catch (error) {
      logger.warn(
        `Brevo sender creation skipped: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    }

    logger.success(`Brevo domain onboarded: ${created.domain_name}`)

    return {
      apiKey,
      domainId: String(created.id),
      domainName: created.domain_name,
      authenticated,
      verified,
      dnsRecords,
      senderId,
      fromEmail,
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
        nextSteps: [
          "Add the DNS records below at your DNS provider",
          "Run domain authentication in Brevo (or re-run with attemptAuthenticate: true)",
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
      `# Brevo domain DNS setup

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
      const domain = await fetchJson<z.infer<typeof BrevoDomainConfigSchema>>(
        `https://api.brevo.com/v3/senders/domains/${encodeURIComponent(secrets.domainName)}`,
        {
          headers: brevoHeaders(secrets.apiKey),
          schema: BrevoDomainConfigSchema,
        },
      )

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
    const domain = await fetchJson<z.infer<typeof BrevoDomainConfigSchema>>(
      `https://api.brevo.com/v3/senders/domains/${encodeURIComponent(secrets.domainName)}`,
      {
        headers: brevoHeaders(secrets.apiKey),
        schema: BrevoDomainConfigSchema,
      },
    )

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
