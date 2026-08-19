import { z } from "zod"

import type {
  ValidationResult,
  WalkthroughData,
} from "../config/schema.js"
import { upsertEnvVars } from "../engine/env.js"
import { fetchJson } from "../engine/http.js"
import {
  injectOtelModule,
  newRelicDashboardUrl,
  newRelicNerdGraphUrl,
  newRelicOtlpEndpoint,
  newRelicOtlpHeaders,
  OTEL_PACKAGES,
  postOtlpJsonTrace,
  syncSharedOtlpEnv,
} from "../engine/otel.js"
import { logger } from "../ui/logger.js"
import type { ServiceAdapter } from "./base.js"

export const NewRelicAdapterConfigSchema = z.object({
  enabled: z.boolean().default(true),
  mode: z.enum(["create", "existing"]).default("existing"),
  accountId: z.coerce.number().int().positive(),
  region: z.enum(["us", "eu", "jp"]).default("us"),
  serviceName: z.string().min(1).default("next-app"),
})

export type NewRelicAdapterConfig = z.infer<typeof NewRelicAdapterConfigSchema>

export interface NewRelicSecrets {
  accountId: number
  region: NewRelicAdapterConfig["region"]
  licenseKey: string
  otlpEndpoint: string
  otlpHeaders: string
  serviceName: string
  ingestKeyId: string
}

const NerdGraphErrorSchema = z.object({
  message: z.string(),
}).passthrough()

const CreatedIngestKeySchema = z.object({
  id: z.union([z.string(), z.number()]).optional(),
  key: z.string().min(1).optional(),
  name: z.string().optional(),
  type: z.string().optional(),
}).passthrough()

const CreateKeysDataSchema = z.object({
  data: z.object({
    apiAccessCreateKeys: z.object({
      createdKeys: z.array(CreatedIngestKeySchema).optional(),
      errors: z.array(NerdGraphErrorSchema).optional(),
    }).optional(),
  }).optional(),
  errors: z.array(NerdGraphErrorSchema).optional(),
}).passthrough()

function nerdGraphHeaders(userApiKey: string): Record<string, string> {
  return {
    "API-Key": userApiKey,
    "Content-Type": "application/json",
  }
}

function firstGraphQLError(
  errors: Array<{ message: string }> | undefined,
): string | undefined {
  return errors?.[0]?.message
}

async function createIngestLicenseKey(
  config: NewRelicAdapterConfig,
  userApiKey: string,
): Promise<{ key: string; id: string }> {
  const payload = await fetchJson<z.infer<typeof CreateKeysDataSchema>>(
    newRelicNerdGraphUrl(config.region),
    {
      method: "POST",
      headers: nerdGraphHeaders(userApiKey),
      body: {
        query: `mutation CreateBootstrapIngestKey($accountId: Int!, $name: String!) {
  apiAccessCreateKeys(keys: {
    ingest: {
      accountId: $accountId
      ingestType: LICENSE
      name: $name
      notes: "Created by bootstrap-cli for OpenTelemetry"
    }
  }) {
    createdKeys { id key name type }
    errors { message type accountId }
  }
}`,
        variables: {
          accountId: config.accountId,
          name: `bootstrap-cli-${config.serviceName}`.slice(0, 64),
        },
      },
      schema: CreateKeysDataSchema,
    },
  )

  const topError = firstGraphQLError(payload.errors)
  if (topError) {
    throw new Error(`New Relic NerdGraph error: ${topError}`)
  }
  const created = payload.data?.apiAccessCreateKeys
  const nestedError = firstGraphQLError(created?.errors)
  if (nestedError) {
    throw new Error(`New Relic ingest key create failed: ${nestedError}`)
  }
  const key = created?.createdKeys?.[0]
  if (!key?.key) {
    throw new Error("New Relic did not return an ingest license key")
  }
  return {
    key: key.key,
    id: key.id === undefined ? "" : String(key.id),
  }
}

export class NewRelicAdapter
  implements ServiceAdapter<NewRelicAdapterConfig, NewRelicSecrets> {
  readonly id = "newrelic"
  readonly name = "New Relic"
  readonly category = "observability" as const
  readonly packages = OTEL_PACKAGES

  async promptOptions(): Promise<NewRelicAdapterConfig> {
    const { text, select } = await import("@clack/prompts")
    const mode = await select({
      message: "New Relic ingest key setup",
      options: [
        {
          value: "existing",
          label: "Use an existing ingest license key (recommended)",
        },
        {
          value: "create",
          label: "Create a new ingest license key via NerdGraph",
        },
      ],
    })
    if (typeof mode !== "string") {
      throw new Error("Cancelled")
    }
    const accountId = await text({
      message: "New Relic account ID",
      validate: (value) => {
        if (!value) {
          return "Required"
        }
        if (!/^[0-9]+$/.test(value)) {
          return "Account ID must be a positive integer"
        }
        return undefined
      },
    })
    if (typeof accountId !== "string") {
      throw new Error("Cancelled")
    }
    const region = await select({
      message: "New Relic data region",
      options: [
        { value: "us", label: "US (otlp.nr-data.net)" },
        { value: "eu", label: "EU (otlp.eu01.nr-data.net)" },
        { value: "jp", label: "JP (otlp.jp.nr-data.net)" },
      ],
    })
    if (typeof region !== "string") {
      throw new Error("Cancelled")
    }
    const serviceName = await text({
      message: "OpenTelemetry service.name",
      initialValue: "next-app",
    })

    return {
      enabled: true,
      mode: mode === "create" ? "create" : "existing",
      accountId: Number(accountId),
      region: region === "eu" || region === "jp" ? region : "us",
      serviceName: typeof serviceName === "string" && serviceName.length > 0
        ? serviceName
        : "next-app",
    }
  }

  async provision(
    config: NewRelicAdapterConfig,
    masterToken: string,
  ): Promise<NewRelicSecrets> {
    logger.info(`Provisioning New Relic OTLP for account ${String(config.accountId)}…`)

    let licenseKey = masterToken
    let ingestKeyId = ""
    if (config.mode === "create") {
      const created = await createIngestLicenseKey(config, masterToken)
      licenseKey = created.key
      ingestKeyId = created.id
    }

    const otlpEndpoint = newRelicOtlpEndpoint(config.region)
    logger.success(`New Relic OTLP ready (${config.region})`)

    return {
      accountId: config.accountId,
      region: config.region,
      licenseKey,
      otlpEndpoint,
      otlpHeaders: newRelicOtlpHeaders(licenseKey),
      serviceName: config.serviceName,
      ingestKeyId,
    }
  }

  async injectCode(
    targetDir: string,
    secrets: NewRelicSecrets,
    config: NewRelicAdapterConfig,
  ): Promise<void> {
    upsertEnvVars(targetDir, {
      NEW_RELIC_OTLP_ENDPOINT: secrets.otlpEndpoint,
      NEW_RELIC_OTLP_HEADERS: secrets.otlpHeaders,
      NEW_RELIC_LICENSE_KEY: secrets.licenseKey,
      NEW_RELIC_ACCOUNT_ID: String(secrets.accountId),
      NEW_RELIC_APP_NAME: config.serviceName,
    })
    injectOtelModule(targetDir)
    syncSharedOtlpEnv(
      targetDir,
      config.serviceName,
      "service.namespace=newrelic,deployment.environment=development",
    )
  }

  async validate(
    secrets: NewRelicSecrets,
    _config: NewRelicAdapterConfig,
  ): Promise<ValidationResult> {
    try {
      const result = await postOtlpJsonTrace({
        endpoint: secrets.otlpEndpoint,
        headers: secrets.otlpHeaders,
        name: "bootstrap-cli newrelic validate",
        serviceName: secrets.serviceName,
        proof: "newrelic-validate",
      })
      if (!result.ok) {
        return {
          success: false,
          details: `New Relic OTLP returned ${String(result.status)}: ${result.body.slice(0, 160)}`,
        }
      }
      return {
        success: true,
        details: "Dispatched a synthetic OTLP span to New Relic",
      }
    } catch (error) {
      return {
        success: false,
        details: error instanceof Error ? error.message : String(error),
      }
    }
  }

  async getWalkthroughData(
    secrets: NewRelicSecrets,
    _config: NewRelicAdapterConfig,
  ): Promise<WalkthroughData> {
    return {
      resourceName: `${secrets.serviceName} (account ${String(secrets.accountId)})`,
      dashboardUrl: newRelicDashboardUrl(secrets.region, secrets.accountId),
      liveStatus: {
        otlpEndpoint: secrets.otlpEndpoint,
        serviceName: secrets.serviceName,
        region: secrets.region,
        accountId: secrets.accountId,
      },
    }
  }
}

export const newrelicAdapter = new NewRelicAdapter()
