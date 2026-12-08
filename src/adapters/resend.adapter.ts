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

export const ResendAdapterConfigSchema = z.object({
  enabled: z.boolean().default(true),
  domain: z.string().min(1),
  apiKeyName: z.string().min(1).default("bootstrap-cli"),
  testEmail: z.string().email().optional(),
})

export type ResendAdapterConfig = z.infer<typeof ResendAdapterConfigSchema>

export interface ResendSecrets {
  apiKey: string
  domainId: string
  domainName: string
  masterToken: string
}

const ResendDomainSchema = z.object({
  id: z.string(),
  name: z.string(),
  status: z.string().optional(),
})

const ResendApiKeySchema = z.object({
  id: z.string(),
  token: z.string(),
  name: z.string().optional(),
})

export class ResendAdapter
implements ServiceAdapter<ResendAdapterConfig, ResendSecrets> {
  readonly id = "resend"
  readonly name = "Resend"
  readonly category = "email" as const
  readonly packages = ["resend"]

  async promptOptions(): Promise<ResendAdapterConfig> {
    const { text } = await import("@clack/prompts")
    const domain = await text({
      message: "Domain to add in Resend",
      placeholder: "example.com",
      validate: (v) => (v && v.length > 0 ? undefined : "Required"),
    })
    if (typeof domain !== "string") {
      throw new Error("Cancelled")
    }
    const apiKeyName = await text({
      message: "API key name",
      initialValue: "bootstrap-cli",
    })
    const testEmail = await text({
      message: "Test email recipient (optional)",
      placeholder: "you@example.com",
    })
    return {
      enabled: true,
      domain,
      apiKeyName: typeof apiKeyName === "string" && apiKeyName.length > 0
        ? apiKeyName
        : "bootstrap-cli",
      testEmail: typeof testEmail === "string" && testEmail.includes("@")
        ? testEmail
        : undefined,
    }
  }

  async provision(
    config: ResendAdapterConfig,
    masterToken: string,
  ): Promise<ResendSecrets> {
    logger.info(`Provisioning Resend domain "${config.domain}"…`)

    const domain = await fetchJson<z.infer<typeof ResendDomainSchema>>(
      "https://api.resend.com/domains",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${masterToken}`,
        },
        body: {
          name: config.domain,
        },
        schema: ResendDomainSchema,
      },
    )

    const apiKey = await fetchJson<z.infer<typeof ResendApiKeySchema>>(
      "https://api.resend.com/api-keys",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${masterToken}`,
        },
        body: {
          name: config.apiKeyName,
          permission: "full_access",
        },
        schema: ResendApiKeySchema,
      },
    )

    logger.success(`Resend domain ready: ${domain.name}`)

    return {
      apiKey: apiKey.token,
      domainId: domain.id,
      domainName: domain.name,
      masterToken,
    }
  }

  async injectCode(
    targetDir: string,
    secrets: ResendSecrets,
    config: ResendAdapterConfig,
  ): Promise<void> {
    upsertEnvVars(targetDir, {
      RESEND_API_KEY: secrets.apiKey,
      RESEND_DOMAIN: secrets.domainName,
      ...(config.testEmail ? { RESEND_TEST_EMAIL: config.testEmail } : {}),
    })

    writeBoilerplate(
      targetDir,
      "lib/resend.ts",
      `import { Resend } from "resend"

export const resend = new Resend(process.env.RESEND_API_KEY)

export async function sendBootstrapEmail(to: string): Promise<void> {
  await resend.emails.send({
    from: \`hello@\${process.env.RESEND_DOMAIN}\`,
    to,
    subject: "Bootstrap CLI test",
    html: "<p>Your Resend integration is working.</p>",
  })
}
`,
    )
  }

  async validate(
    secrets: ResendSecrets,
    config: ResendAdapterConfig,
  ): Promise<ValidationResult> {
    const to = config.testEmail
    if (!to) {
      return {
        success: true,
        details: "Skipped email send (no testEmail configured); domain and key provisioned",
      }
    }

    try {
      const result = await fetchJson<{ id: string }>(
        "https://api.resend.com/emails",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${secrets.apiKey}`,
          },
          body: {
            from: `bootstrap@${secrets.domainName}`,
            to: [to],
            subject: "bootstrap-cli test email",
            html: "<p>Synthetic test from @jeremydavidson/bootstrap-cli</p>",
          },
        },
      )

      return {
        success: true,
        details: `Sent test email ${result.id} to ${to}`,
      }
    } catch (error) {
      return {
        success: false,
        details: error instanceof Error ? error.message : String(error),
      }
    }
  }

  async getWalkthroughData(
    secrets: ResendSecrets,
    _config: ResendAdapterConfig,
  ): Promise<WalkthroughData> {
    const domain = await fetchJson<{
      id: string
      name: string
      status: string
    }>(
      `https://api.resend.com/domains/${secrets.domainId}`,
      {
        headers: {
          Authorization: `Bearer ${secrets.masterToken}`,
        },
      },
    )

    return {
      resourceName: domain.name,
      dashboardUrl: `https://resend.com/domains/${secrets.domainId}`,
      liveStatus: {
        domainId: domain.id,
        dnsStatus: domain.status,
      },
    }
  }
}

export const resendAdapter = new ResendAdapter()
