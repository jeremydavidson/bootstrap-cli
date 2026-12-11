import { z } from "zod"

import {
  GrafanaServiceConfigSchema,
  type ValidationResult,
  type WalkthroughData,
} from "../config/schema.js"
import { upsertEnvVars } from "../engine/env.js"
import { fetchJson, HttpError } from "../engine/http.js"
import {
  grafanaOtlpBaseUrl,
  grafanaOtlpHeaders,
  injectOtelModule,
  OTEL_PACKAGES,
  postOtlpJsonSignals,
  promptOtelSignals,
  sanitizeGrafanaResourceName,
  syncSharedOtlpEnv,
} from "../engine/otel.js"
import { logger } from "../ui/logger.js"
import type { ServiceAdapter } from "./base.js"

/**
 * Zod schema for interactive/runtime config used by the Grafana Cloud OpenTelemetry adapter.
 */
export const GrafanaAdapterConfigSchema = GrafanaServiceConfigSchema

/**
 * Runtime configuration for the Grafana Cloud OpenTelemetry adapter.
 */
export type GrafanaAdapterConfig = z.infer<typeof GrafanaAdapterConfigSchema>

/**
 * Secrets and resource ids produced by Grafana Cloud OpenTelemetry provisioning.
 */
export interface GrafanaSecrets {
  orgSlug: string
  stackSlug: string
  stackId: string
  stackUrl: string
  regionSlug: string
  instanceId: string
  otlpEndpoint: string
  otlpHeaders: string
  serviceName: string
}

/**
 * Zod schema for grafana stack.
 */
const GrafanaStackSchema = z.object({
  id: z.union([z.string(), z.number()]),
  slug: z.string(),
  name: z.string().optional(),
  url: z.string().optional(),
  orgSlug: z.string().optional(),
  regionSlug: z.string().optional(),
  hmInstancePromId: z.union([z.string(), z.number()]).optional(),
  status: z.string().optional(),
}).passthrough()

/**
 * Zod schema for grafana stack list.
 */
const GrafanaStackListSchema = z.union([
  z.array(GrafanaStackSchema),
  z.object({ items: z.array(GrafanaStackSchema) }).passthrough(),
])

/**
 * Zod schema for grafana connections.
 */
const GrafanaConnectionsSchema = z.object({
  otlpHttpUrl: z.string().url(),
}).passthrough()

/**
 * Zod schema for grafana access policy.
 */
const GrafanaAccessPolicySchema = z.object({
  id: z.string(),
  name: z.string().optional(),
}).passthrough()

/**
 * Zod schema for grafana access policy list.
 */
const GrafanaAccessPolicyListSchema = z.union([
  z.array(GrafanaAccessPolicySchema),
  z.object({ items: z.array(GrafanaAccessPolicySchema) }).passthrough(),
])

/**
 * Zod schema for grafana token.
 */
const GrafanaTokenSchema = z.object({
  id: z.string().optional(),
  token: z.string().min(1),
  name: z.string().optional(),
}).passthrough()

/**
 * Cloud headers.
 */
function cloudHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
  }
}

/**
 * As list.
 */
function asList<T>(
  parsed: T[] | { items: T[] },
): T[] {
  return Array.isArray(parsed) ? parsed : parsed.items
}

/**
 * Stack id.
 */
function stackId(stack: z.infer<typeof GrafanaStackSchema>): string {
  return String(stack.id)
}

/**
 * Metrics instance id.
 */
function metricsInstanceId(stack: z.infer<typeof GrafanaStackSchema>): string {
  if (stack.hmInstancePromId === undefined) {
    throw new Error(
      `Grafana stack "${stack.slug}" is missing hmInstancePromId (OTLP Basic username)`,
    )
  }
  return String(stack.hmInstancePromId)
}

/**
 * Lists stacks.
 */
async function listStacks(
  orgSlug: string,
  token: string,
): Promise<z.infer<typeof GrafanaStackSchema>[]> {
  const payload = await fetchJson<z.infer<typeof GrafanaStackListSchema>>(
    `https://grafana.com/api/orgs/${orgSlug}/instances`,
    {
      headers: cloudHeaders(token),
      schema: GrafanaStackListSchema,
    },
  )
  return asList(payload)
}

/**
 * Creates stack.
 */
async function createStack(
  config: GrafanaAdapterConfig,
  token: string,
): Promise<z.infer<typeof GrafanaStackSchema>> {
  return fetchJson<z.infer<typeof GrafanaStackSchema>>(
    "https://grafana.com/api/instances",
    {
      method: "POST",
      headers: cloudHeaders(token),
      body: {
        name: `${config.stackSlug}.grafana.net`,
        slug: config.stackSlug,
        region: config.region,
      },
      schema: GrafanaStackSchema,
    },
  )
}

/**
 * Stack connections.
 */
async function stackConnections(
  stackSlug: string,
  token: string,
): Promise<z.infer<typeof GrafanaConnectionsSchema>> {
  return fetchJson<z.infer<typeof GrafanaConnectionsSchema>>(
    `https://grafana.com/api/instances/${stackSlug}/connections`,
    {
      headers: cloudHeaders(token),
      schema: GrafanaConnectionsSchema,
    },
  )
}

/**
 * Lists access policies.
 */
async function listAccessPolicies(
  regionSlug: string,
  token: string,
): Promise<z.infer<typeof GrafanaAccessPolicySchema>[]> {
  const payload = await fetchJson<z.infer<typeof GrafanaAccessPolicyListSchema>>(
    `https://www.grafana.com/api/v1/accesspolicies?region=${encodeURIComponent(regionSlug)}`,
    {
      headers: cloudHeaders(token),
      schema: GrafanaAccessPolicyListSchema,
    },
  )
  return asList(payload)
}

/**
 * Creates access policy.
 */
async function createAccessPolicy(
  stack: z.infer<typeof GrafanaStackSchema>,
  policyName: string,
  token: string,
): Promise<z.infer<typeof GrafanaAccessPolicySchema>> {
  const regionSlug = stack.regionSlug ?? "us"
  try {
    return await fetchJson<z.infer<typeof GrafanaAccessPolicySchema>>(
      `https://www.grafana.com/api/v1/accesspolicies?region=${encodeURIComponent(regionSlug)}`,
      {
        method: "POST",
        headers: cloudHeaders(token),
        body: {
          name: policyName,
          displayName: `bootstrap-cli ${stack.slug}`,
          scopes: ["metrics:write", "logs:write", "traces:write"],
          realms: [
            {
              type: "stack",
              identifier: stackId(stack),
            },
          ],
        },
        schema: GrafanaAccessPolicySchema,
      },
    )
  } catch (error) {
    if (!(error instanceof HttpError) || error.status !== 409) {
      throw error
    }
    const existing = (await listAccessPolicies(regionSlug, token))
      .find((policy) => policy.name === policyName)
    if (!existing) {
      throw new Error(
        `Grafana access policy "${policyName}" already exists but could not be loaded`,
      )
    }
    return existing
  }
}

/**
 * Creates access policy token.
 */
async function createAccessPolicyToken(
  policyId: string,
  tokenName: string,
  regionSlug: string,
  token: string,
): Promise<string> {
  const created = await fetchJson<z.infer<typeof GrafanaTokenSchema>>(
    `https://www.grafana.com/api/v1/tokens?region=${encodeURIComponent(regionSlug)}`,
    {
      method: "POST",
      headers: cloudHeaders(token),
      body: {
        name: tokenName,
        displayName: tokenName,
        accessPolicyId: policyId,
      },
      schema: GrafanaTokenSchema,
    },
  )
  return created.token
}

/**
 * Adapter implementation for Grafana Cloud OpenTelemetry.
 */
export class GrafanaAdapter
implements ServiceAdapter<GrafanaAdapterConfig, GrafanaSecrets> {
  readonly id = "grafana"
  readonly name = "Grafana Cloud"
  readonly category = "observability" as const
  readonly packages = OTEL_PACKAGES

  async promptOptions(): Promise<GrafanaAdapterConfig> {
    const { text, select } = await import("@clack/prompts")
    const mode = await select({
      message: "Grafana Cloud stack setup",
      options: [
        {
          value: "existing",
          label: "Use existing stack (recommended)",
        },
        {
          value: "create",
          label: "Create a new Grafana Cloud stack",
        },
      ],
    })
    if (typeof mode !== "string") {
      throw new Error("Cancelled")
    }
    const orgSlug = await text({
      message: "Grafana.com organization slug",
      validate: (value) => (value && value.length > 0 ? undefined : "Required"),
    })
    if (typeof orgSlug !== "string") {
      throw new Error("Cancelled")
    }
    const stackSlug = await text({
      message: "Grafana Cloud stack slug",
      placeholder: "my-stack",
      validate: (value) => (value && value.length > 0 ? undefined : "Required"),
    })
    if (typeof stackSlug !== "string") {
      throw new Error("Cancelled")
    }
    const region = await text({
      message: "Stack region (used when creating a stack)",
      initialValue: "us",
    })
    const otel = await promptOtelSignals({
      serviceNamespace: stackSlug,
    })

    return {
      enabled: true,
      mode: mode === "create" ? "create" : "existing",
      orgSlug,
      stackSlug,
      region: typeof region === "string" && region.length > 0 ? region : "us",
      ...otel,
    }
  }

  async provision(
    config: GrafanaAdapterConfig,
    masterToken: string,
  ): Promise<GrafanaSecrets> {
    logger.info(`Provisioning Grafana Cloud OTLP for stack "${config.stackSlug}"…`)

    let stack: z.infer<typeof GrafanaStackSchema>
    if (config.mode === "create") {
      stack = await createStack(config, masterToken)
    } else {
      const stacks = await listStacks(config.orgSlug, masterToken)
      const match = stacks.find((item) => item.slug === config.stackSlug)
      if (!match) {
        const available = stacks.map((item) => item.slug).join(", ") || "(none)"
        throw new Error(
          `Grafana stack "${config.stackSlug}" was not found in org "${config.orgSlug}".`
          + ` Available: ${available}`,
        )
      }
      stack = match
    }

    const connections = await stackConnections(stack.slug, masterToken)
    const instanceId = metricsInstanceId(stack)
    const regionSlug = stack.regionSlug ?? config.region
    const policyName = `bootstrap-${sanitizeGrafanaResourceName(config.serviceName)}`
    const tokenName = `${policyName}-otlp`
    const policy = await createAccessPolicy(stack, policyName, masterToken)
    const ingestToken = await createAccessPolicyToken(
      policy.id,
      tokenName,
      regionSlug,
      masterToken,
    )

    logger.success(`Grafana Cloud OTLP ready for ${stack.slug}`)

    return {
      orgSlug: stack.orgSlug ?? config.orgSlug,
      stackSlug: stack.slug,
      stackId: stackId(stack),
      stackUrl: stack.url ?? `https://${stack.slug}.grafana.net`,
      regionSlug,
      instanceId,
      otlpEndpoint: grafanaOtlpBaseUrl(connections.otlpHttpUrl),
      otlpHeaders: grafanaOtlpHeaders(instanceId, ingestToken),
      serviceName: config.serviceName,
    }
  }

  async injectCode(
    targetDir: string,
    secrets: GrafanaSecrets,
    config: GrafanaAdapterConfig,
  ): Promise<void> {
    upsertEnvVars(targetDir, {
      GRAFANA_OTLP_ENDPOINT: secrets.otlpEndpoint,
      GRAFANA_OTLP_HEADERS: secrets.otlpHeaders,
      GRAFANA_INSTANCE_ID: secrets.instanceId,
      GRAFANA_STACK_SLUG: secrets.stackSlug,
      GRAFANA_STACK_URL: secrets.stackUrl,
      GRAFANA_ORG_SLUG: secrets.orgSlug,
    })
    injectOtelModule(targetDir)
    syncSharedOtlpEnv(targetDir, {
      serviceName: config.serviceName,
      serviceNamespace: config.serviceNamespace ?? secrets.stackSlug,
      deploymentEnvironment: config.deploymentEnvironment ?? "development",
      exportLogs: config.exportLogs !== false,
      exportMetrics: config.exportMetrics !== false,
      captureConsoleLogs: config.captureConsoleLogs !== false,
    })
  }

  async validate(
    secrets: GrafanaSecrets,
    config: GrafanaAdapterConfig,
  ): Promise<ValidationResult> {
    try {
      return await postOtlpJsonSignals({
        endpoint: secrets.otlpEndpoint,
        headers: secrets.otlpHeaders,
        name: "bootstrap-cli grafana validate",
        serviceName: secrets.serviceName,
        proof: "grafana-validate",
        extraResource: {
          "service.namespace": config.serviceNamespace ?? secrets.stackSlug,
          "deployment.environment": config.deploymentEnvironment ?? "development",
        },
        logs: config.exportLogs !== false,
        metrics: config.exportMetrics !== false,
      })
    } catch (error) {
      return {
        success: false,
        details: error instanceof Error ? error.message : String(error),
      }
    }
  }

  async getWalkthroughData(
    secrets: GrafanaSecrets,
    _config: GrafanaAdapterConfig,
  ): Promise<WalkthroughData> {
    return {
      resourceName: `${secrets.orgSlug}/${secrets.stackSlug}`,
      dashboardUrl: `${secrets.stackUrl.replace(/\/$/, "")}/explore`,
      liveStatus: {
        otlpEndpoint: secrets.otlpEndpoint,
        serviceName: secrets.serviceName,
        instanceId: secrets.instanceId,
        region: secrets.regionSlug,
        signals: "traces, logs, metrics",
      },
    }
  }
}

/**
 * Registered ServiceAdapter for Grafana Cloud OpenTelemetry.
 */
export const grafanaAdapter = new GrafanaAdapter()
