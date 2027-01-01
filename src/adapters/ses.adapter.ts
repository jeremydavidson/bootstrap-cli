import {
  GetIdentityDkimAttributesCommand,
  GetIdentityVerificationAttributesCommand,
  SendEmailCommand,
  SESClient,
  VerifyDomainDkimCommand,
  VerifyDomainIdentityCommand,
} from "@aws-sdk/client-ses"
import {
  fromEnv,
  fromIni,
  fromNodeProviderChain,
} from "@aws-sdk/credential-providers"
import type { AwsCredentialIdentity } from "@aws-sdk/types"

import { DEFAULT_AWS_REGION } from "../config/aws-region.js"
import type {
  SesServiceConfig,
  ValidationResult,
  WalkthroughData,
} from "../config/schema.js"
import { SesServiceConfigSchema } from "../config/schema.js"
import { writeBoilerplate } from "../engine/ast.js"
import {
  type DnsRecordInput,
  existingCloudflareApiToken,
  promptCloudflareApiToken,
  upsertCloudflareDnsRecords,
} from "../engine/cloudflare-dns.js"
import { upsertEnvVars } from "../engine/env.js"
import { logger } from "../ui/logger.js"
import type { ServiceAdapter } from "./base.js"

/**
 * Sentinel master token when CLI setup uses a named AWS shared profile.
 */
export const SES_TOKEN_PROFILE = "aws-profile"

/**
 * Sentinel master token when CLI setup uses the default AWS credential chain.
 */
export const SES_TOKEN_DEFAULT = "aws-default"

/**
 * Zod schema for interactive/runtime config used by the Amazon SES adapter.
 */
export const SesAdapterConfigSchema = SesServiceConfigSchema

/**
 * Runtime configuration for the Amazon SES adapter.
 */
export type SesAdapterConfig = SesServiceConfig

/**
 * Secrets and resource ids produced by Amazon SES provisioning.
 */
export interface SesSecrets {
  region: string
  domain: string
  fromEmail: string
  verificationToken: string
  dkimTokens: string[]
  setupAuthMode: SesAdapterConfig["setupAuthMode"]
  appAuthMode: SesAdapterConfig["appAuthMode"]
  profile?: string
  accessKeyId?: string
  secretAccessKey?: string
  sessionToken?: string
}

/**
 * Returns true when the master token is a SES auth-mode sentinel (not a secret key).
 */
export function isSesAuthSentinel(token: string): boolean {
  return token === SES_TOKEN_PROFILE || token === SES_TOKEN_DEFAULT
}

/**
 * Builds DNS records required to verify an SES domain and enable Easy DKIM.
 */
export function buildSesDnsRecords(
  _domain: string,
  verificationToken: string,
  dkimTokens: string[],
): DnsRecordInput[] {
  const records: DnsRecordInput[] = [
    {
      type: "TXT",
      hostName: "_amazonses",
      value: verificationToken,
    },
  ]
  for (const token of dkimTokens) {
    records.push({
      type: "CNAME",
      hostName: `${token}._domainkey`,
      value: `${token}.dkim.amazonses.com`,
    })
  }
  return records
}

/**
 * Formats SES DNS records as copy/paste-friendly instructions.
 */
export function formatSesDnsInstructions(
  domain: string,
  verificationToken: string,
  dkimTokens: string[],
  region = DEFAULT_AWS_REGION,
): string {
  const records = buildSesDnsRecords(domain, verificationToken, dkimTokens)
  const lines = [
    `Amazon SES DNS records for ${domain}`,
    "Add each record at your DNS provider, then wait for SES to verify the identity.",
    "",
  ]
  for (const record of records) {
    lines.push(`${record.type}\t${record.hostName}\t${record.value}`)
  }
  lines.push("")
  lines.push(
    `Dashboard: https://${region}.console.aws.amazon.com/ses/home?region=${region}#/verified-identities`,
  )
  return lines.join("\n")
}

/**
 * Resolves AwsCredentialIdentity (or a provider) for CLI SES calls.
 */
export function resolveSesSetupCredentials(
  config: SesAdapterConfig,
  masterToken: string,
): AwsCredentialIdentity | ReturnType<typeof fromNodeProviderChain> {
  if (config.setupAuthMode === "accessKey" || !isSesAuthSentinel(masterToken)) {
    const accessKeyId = config.accessKeyId?.trim()
    const secretAccessKey = masterToken.trim()
    if (!accessKeyId) {
      throw new Error(
        'SES setupAuthMode "accessKey" requires services.ses.accessKeyId',
      )
    }
    if (!secretAccessKey || isSesAuthSentinel(secretAccessKey)) {
      throw new Error(
        'SES setupAuthMode "accessKey" requires tokens.ses to be the secret access key',
      )
    }
    return {
      accessKeyId,
      secretAccessKey,
      ...(config.sessionToken ? { sessionToken: config.sessionToken } : {}),
    }
  }

  if (config.setupAuthMode === "profile" || masterToken === SES_TOKEN_PROFILE) {
    const profile = config.profile?.trim() || "default"
    return fromIni({ profile })
  }

  return fromNodeProviderChain()
}

/**
 * Creates an SES client for CLI provisioning using the configured setup auth mode.
 */
export function createSesSetupClient(
  config: SesAdapterConfig,
  masterToken: string,
): SESClient {
  return new SESClient({
    region: config.region,
    credentials: resolveSesSetupCredentials(config, masterToken),
  })
}

/**
 * Adapter implementation for Amazon SES transactional email.
 */
export class SesAdapter
implements ServiceAdapter<SesAdapterConfig, SesSecrets> {
  readonly id = "ses"
  readonly name = "Amazon SES"
  readonly category = "email" as const
  readonly packages = ["@aws-sdk/client-ses"]

  async promptOptions(): Promise<SesAdapterConfig> {
    const { confirm, select, text } = await import("@clack/prompts")

    const setupAuthMode = await select({
      message: "How should the CLI authenticate to AWS for SES setup?",
      options: [
        {
          value: "default",
          label: "Default credential chain (env, shared files, SSO, IAM role)",
        },
        {
          value: "profile",
          label: "Named profile from ~/.aws/credentials or ~/.aws/config",
        },
        {
          value: "accessKey",
          label: "Static IAM access key id + secret access key",
        },
      ],
      initialValue: "default",
    })
    if (typeof setupAuthMode !== "string") {
      throw new Error("Cancelled")
    }

    let profile: string | undefined
    let accessKeyId: string | undefined
    let sessionToken: string | undefined

    if (setupAuthMode === "profile") {
      const profileResult = await text({
        message: "AWS shared credentials profile name",
        initialValue: process.env.AWS_PROFILE || "default",
        validate: (v) => (v && v.length > 0 ? undefined : "Required"),
      })
      if (typeof profileResult !== "string") {
        throw new Error("Cancelled")
      }
      profile = profileResult
    }

    if (setupAuthMode === "accessKey") {
      const keyId = await text({
        message: "AWS access key id",
        placeholder: "AKIA…",
        validate: (v) => (v && v.length > 0 ? undefined : "Required"),
      })
      if (typeof keyId !== "string") {
        throw new Error("Cancelled")
      }
      accessKeyId = keyId
      const session = await text({
        message: "AWS session token (optional, for temporary credentials)",
        placeholder: "leave blank if not using STS",
      })
      if (typeof session === "string" && session.length > 0) {
        sessionToken = session
      }
    }

    const appAuthMode = await select({
      message: "How should the Next.js app authenticate to SES at runtime?",
      options: [
        {
          value: "accessKey",
          label: "Static access keys in .env (AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY)",
        },
        {
          value: "default",
          label: "Default chain only (IAM role / ambient credentials; no keys written)",
        },
      ],
      initialValue: setupAuthMode === "accessKey" ? "accessKey" : "default",
    })
    if (typeof appAuthMode !== "string") {
      throw new Error("Cancelled")
    }

    const regionResult = await text({
      message: "AWS region for SES",
      initialValue: process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || DEFAULT_AWS_REGION,
      validate: (v) => (v && v.length > 0 ? undefined : "Required"),
    })
    if (typeof regionResult !== "string") {
      throw new Error("Cancelled")
    }

    const domainResult = await text({
      message: "Sending domain to verify in SES",
      placeholder: "example.com",
      validate: (v) => (v && v.length > 0 ? undefined : "Required"),
    })
    if (typeof domainResult !== "string") {
      throw new Error("Cancelled")
    }

    const fromEmailResult = await text({
      message: "Default from email (optional)",
      placeholder: `hello@${domainResult}`,
    })
    const fromEmail =
      typeof fromEmailResult === "string" && fromEmailResult.includes("@")
        ? fromEmailResult
        : undefined

    const fromNameResult = await text({
      message: "Default from name",
      initialValue: "Bootstrap",
    })
    const fromName =
      typeof fromNameResult === "string" && fromNameResult.length > 0
        ? fromNameResult
        : "Bootstrap"

    const testEmailResult = await text({
      message: "Test email recipient (optional)",
      placeholder: "you@example.com",
    })
    const testEmail =
      typeof testEmailResult === "string" && testEmailResult.includes("@")
        ? testEmailResult
        : undefined

    const applyDns = await confirm({
      message: "Apply SES verification/DKIM DNS records via Cloudflare?",
      initialValue: false,
    })
    if (typeof applyDns !== "boolean") {
      throw new Error("Cancelled")
    }

    let cloudflareApiToken: string | undefined
    if (applyDns) {
      cloudflareApiToken = await promptCloudflareApiToken(
        existingCloudflareApiToken(),
      )
    }

    return {
      enabled: true,
      mode: "create",
      region: regionResult,
      domain: domainResult,
      fromEmail,
      fromName,
      testEmail,
      setupAuthMode: setupAuthMode as SesAdapterConfig["setupAuthMode"],
      appAuthMode: appAuthMode as SesAdapterConfig["appAuthMode"],
      profile,
      accessKeyId,
      sessionToken,
      applyDnsViaCloudflare: applyDns,
      cloudflareApiToken,
    }
  }

  async promptMasterToken(config: SesAdapterConfig): Promise<string> {
    if (config.setupAuthMode === "profile") {
      return SES_TOKEN_PROFILE
    }
    if (config.setupAuthMode === "default") {
      return SES_TOKEN_DEFAULT
    }

    const { password } = await import("@clack/prompts")
    const secret = await password({
      message: "AWS secret access key",
      validate: (v) => (v && v.length > 0 ? undefined : "Required"),
    })
    if (typeof secret !== "string") {
      throw new Error("Cancelled")
    }
    return secret
  }

  async provision(
    config: SesAdapterConfig,
    masterToken: string,
  ): Promise<SesSecrets> {
    const client = createSesSetupClient(config, masterToken)
    const domain = config.domain.trim().toLowerCase()
    const fromEmail = (config.fromEmail?.trim() || `hello@${domain}`).toLowerCase()

    logger.info(`Provisioning Amazon SES identity for "${domain}" in ${config.region}…`)

    const verify = await client.send(
      new VerifyDomainIdentityCommand({ Domain: domain }),
    )
    const verificationToken = verify.VerificationToken
    if (!verificationToken) {
      throw new Error("SES VerifyDomainIdentity did not return a verification token")
    }

    const dkim = await client.send(
      new VerifyDomainDkimCommand({ Domain: domain }),
    )
    const dkimTokens = dkim.DkimTokens ?? []
    if (dkimTokens.length === 0) {
      logger.warn("SES did not return DKIM tokens; domain verification TXT still applies")
    }

    if (config.applyDnsViaCloudflare) {
      const token =
        config.cloudflareApiToken?.trim()
        || existingCloudflareApiToken()
      if (!token) {
        throw new Error(
          "applyDnsViaCloudflare is true but no Cloudflare API token was provided",
        )
      }
      const result = await upsertCloudflareDnsRecords(
        token,
        domain,
        buildSesDnsRecords(domain, verificationToken, dkimTokens),
      )
      if (!result.applied) {
        logger.warn(result.details)
        logger.info(
          formatSesDnsInstructions(domain, verificationToken, dkimTokens, config.region),
        )
      } else {
        logger.success(
          `Cloudflare DNS upserted (${result.created} created, ${result.updated} updated, ${result.unchanged} unchanged)`,
        )
      }
    } else {
      logger.info(
        formatSesDnsInstructions(domain, verificationToken, dkimTokens, config.region),
      )
    }

    const secrets: SesSecrets = {
      region: config.region,
      domain,
      fromEmail,
      verificationToken,
      dkimTokens,
      setupAuthMode: config.setupAuthMode,
      appAuthMode: config.appAuthMode,
      profile: config.profile,
      accessKeyId: config.accessKeyId,
      sessionToken: config.sessionToken,
    }

    if (config.appAuthMode === "accessKey") {
      if (config.setupAuthMode === "accessKey" && !isSesAuthSentinel(masterToken)) {
        secrets.secretAccessKey = masterToken
        secrets.accessKeyId = config.accessKeyId
      } else {
        const resolved = await resolveStaticKeysForApp(config, masterToken)
        secrets.accessKeyId = resolved.accessKeyId
        secrets.secretAccessKey = resolved.secretAccessKey
        secrets.sessionToken = resolved.sessionToken ?? config.sessionToken
      }
    }

    logger.success(`Amazon SES identity registered for ${domain}`)
    return secrets
  }

  async injectCode(
    targetDir: string,
    secrets: SesSecrets,
    config: SesAdapterConfig,
  ): Promise<void> {
    const env: Record<string, string> = {
      AWS_REGION: secrets.region,
      SES_REGION: secrets.region,
      SES_DOMAIN: secrets.domain,
      SES_FROM_EMAIL: secrets.fromEmail,
      SES_FROM_NAME: config.fromName || "Bootstrap",
      SES_SETUP_AUTH_MODE: secrets.setupAuthMode,
      SES_APP_AUTH_MODE: secrets.appAuthMode,
      ...(config.testEmail ? { SES_TEST_EMAIL: config.testEmail } : {}),
    }

    if (secrets.appAuthMode === "accessKey") {
      if (!secrets.accessKeyId || !secrets.secretAccessKey) {
        throw new Error(
          'SES appAuthMode "accessKey" requires access key credentials to write into .env',
        )
      }
      env.AWS_ACCESS_KEY_ID = secrets.accessKeyId
      env.AWS_SECRET_ACCESS_KEY = secrets.secretAccessKey
      if (secrets.sessionToken) {
        env.AWS_SESSION_TOKEN = secrets.sessionToken
      }
    } else if (secrets.profile) {
      env.AWS_PROFILE = secrets.profile
    }

    upsertEnvVars(targetDir, env)

    writeBoilerplate(
      targetDir,
      "lib/ses.ts",
      `import { SESClient, SendEmailCommand } from "@aws-sdk/client-ses"

/**
 * SES client for the target app.
 * appAuthMode "${secrets.appAuthMode}": ${
  secrets.appAuthMode === "accessKey"
    ? "uses AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY from the environment"
    : "uses the AWS default credential provider chain (IAM role, shared files, SSO, env)"
}.
 */
export const ses = new SESClient({
  region: process.env.SES_REGION || process.env.AWS_REGION || "${secrets.region}",
})

export async function sendBootstrapEmail(to: string): Promise<string | undefined> {
  const from = process.env.SES_FROM_EMAIL
  if (!from) {
    throw new Error("SES_FROM_EMAIL is not set")
  }
  const result = await ses.send(
    new SendEmailCommand({
      Source: process.env.SES_FROM_NAME
        ? \`\${process.env.SES_FROM_NAME} <\${from}>\`
        : from,
      Destination: { ToAddresses: [to] },
      Message: {
        Subject: { Data: "Bootstrap CLI test", Charset: "UTF-8" },
        Body: {
          Html: {
            Data: "<p>Your Amazon SES integration is working.</p>",
            Charset: "UTF-8",
          },
        },
      },
    }),
  )
  return result.MessageId
}
`,
    )

    writeBoilerplate(
      targetDir,
      "config/ses-domain.json",
      `${JSON.stringify(
        {
          provider: "ses",
          region: secrets.region,
          domain: secrets.domain,
          fromEmail: secrets.fromEmail,
          verificationToken: secrets.verificationToken,
          dkimTokens: secrets.dkimTokens,
          dnsRecords: buildSesDnsRecords(
            secrets.domain,
            secrets.verificationToken,
            secrets.dkimTokens,
          ),
          dashboardUrl: `https://${secrets.region}.console.aws.amazon.com/ses/home?region=${secrets.region}#/verified-identities`,
          nextSteps: [
            "Wait for SES domain verification after DNS propagates",
            "Request production access if the account is still in the SES sandbox",
            ...(config.testEmail ? ["Send a test email"] : []),
          ],
        },
        null,
        2,
      )}\n`,
    )
  }

  async validate(
    secrets: SesSecrets,
    config: SesAdapterConfig,
  ): Promise<ValidationResult> {
    const to = config.testEmail
    if (!to) {
      return {
        success: true,
        details:
          "Skipped email send (no testEmail configured); SES identity was registered",
      }
    }

    try {
      const client = new SESClient({
        region: secrets.region,
        credentials: secrets.appAuthMode === "accessKey"
          && secrets.accessKeyId
          && secrets.secretAccessKey
          ? {
            accessKeyId: secrets.accessKeyId,
            secretAccessKey: secrets.secretAccessKey,
            ...(secrets.sessionToken
              ? { sessionToken: secrets.sessionToken }
              : {}),
          }
          : resolveSesSetupCredentials(
            {
              ...config,
              setupAuthMode: secrets.setupAuthMode,
              accessKeyId: secrets.accessKeyId,
              profile: secrets.profile,
              sessionToken: secrets.sessionToken,
            },
            secrets.secretAccessKey
              || (secrets.setupAuthMode === "profile"
                ? SES_TOKEN_PROFILE
                : SES_TOKEN_DEFAULT),
          ),
      })

      const result = await client.send(
        new SendEmailCommand({
          Source: secrets.fromEmail,
          Destination: { ToAddresses: [to] },
          Message: {
            Subject: { Data: "bootstrap-cli test email", Charset: "UTF-8" },
            Body: {
              Html: {
                Data: "<p>Synthetic test from @crossingcontour/bootstrap-cli</p>",
                Charset: "UTF-8",
              },
            },
          },
        }),
      )

      return {
        success: true,
        details: `Sent test email ${result.MessageId ?? "(no message id)"} to ${to}`,
      }
    } catch (error) {
      return {
        success: false,
        details: error instanceof Error ? error.message : String(error),
      }
    }
  }

  async getWalkthroughData(
    secrets: SesSecrets,
    config: SesAdapterConfig,
  ): Promise<WalkthroughData> {
    const client = createSesSetupClient(
      {
        ...config,
        setupAuthMode: secrets.setupAuthMode,
        accessKeyId: secrets.accessKeyId,
        profile: secrets.profile,
        sessionToken: secrets.sessionToken,
      },
      secrets.secretAccessKey
        || (secrets.setupAuthMode === "profile"
          ? SES_TOKEN_PROFILE
          : SES_TOKEN_DEFAULT),
    )

    const [verification, dkim] = await Promise.all([
      client.send(
        new GetIdentityVerificationAttributesCommand({
          Identities: [secrets.domain],
        }),
      ),
      client.send(
        new GetIdentityDkimAttributesCommand({
          Identities: [secrets.domain],
        }),
      ),
    ])

    const verificationStatus =
      verification.VerificationAttributes?.[secrets.domain]?.VerificationStatus
      ?? "Unknown"
    const dkimStatus =
      dkim.DkimAttributes?.[secrets.domain]?.DkimVerificationStatus
      ?? "Unknown"

    return {
      resourceName: secrets.domain,
      dashboardUrl:
        `https://${secrets.region}.console.aws.amazon.com/ses/home?region=${secrets.region}#/verified-identities`,
      liveStatus: {
        region: secrets.region,
        fromEmail: secrets.fromEmail,
        verificationStatus,
        dkimStatus,
        setupAuthMode: secrets.setupAuthMode,
        appAuthMode: secrets.appAuthMode,
      },
    }
  }
}

async function resolveStaticKeysForApp(
  config: SesAdapterConfig,
  masterToken: string,
): Promise<{
  accessKeyId: string
  secretAccessKey: string
  sessionToken?: string
}> {
  if (config.accessKeyId && !isSesAuthSentinel(masterToken)) {
    return {
      accessKeyId: config.accessKeyId,
      secretAccessKey: masterToken,
      sessionToken: config.sessionToken,
    }
  }

  try {
    const provider = config.setupAuthMode === "profile"
      ? fromIni({ profile: config.profile || "default" })
      : config.setupAuthMode === "default"
        ? fromNodeProviderChain()
        : fromEnv()
    const creds = await provider()
    if (!creds.accessKeyId || !creds.secretAccessKey) {
      throw new Error("Resolved AWS credentials were incomplete")
    }
    return {
      accessKeyId: creds.accessKeyId,
      secretAccessKey: creds.secretAccessKey,
      sessionToken: creds.sessionToken,
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(
      `SES appAuthMode "accessKey" could not resolve static credentials from setup auth (${message}). `
      + "Use setupAuthMode \"accessKey\", or switch appAuthMode to \"default\".",
    )
  }
}

/**
 * Registered ServiceAdapter for Amazon SES.
 */
export const sesAdapter = new SesAdapter()
