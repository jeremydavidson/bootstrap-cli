import * as p from "@clack/prompts"
import { z } from "zod"

import {
  type OtlpServiceConfig,
  OtlpServiceConfigSchema,
  type ValidationResult,
  type WalkthroughData,
} from "../config/schema.js"
import { upsertEnvVars } from "../engine/env.js"
import {
  encodeOtlpHeaders,
  injectOtelModule,
  OTEL_PACKAGES,
  otlpSignalUrl,
  postOtlpJsonSignals,
  syncSharedOtlpEnv,
} from "../engine/otel.js"
import type { ServiceAdapter } from "./base.js"

/**
 * Zod schema for interactive/runtime config used by the generic OTLP/HTTP collector adapter.
 */
export const OtlpAdapterConfigSchema = OtlpServiceConfigSchema

/**
 * Runtime configuration for the generic OTLP/HTTP collector adapter.
 */
export type OtlpAdapterConfig = OtlpServiceConfig

/**
 * Zod schema for otlp secrets.
 */
const OtlpSecretsSchema = z.object({
  endpoint: z.string().url(),
  headers: z.string(),
  serviceName: z.string().min(1),
})

/**
 * Secrets and resource ids produced by generic OTLP/HTTP collector provisioning.
 */
export type OtlpSecrets = z.infer<typeof OtlpSecretsSchema>

/**
 * Headers for config.
 */
function headersForConfig(config: OtlpAdapterConfig, token: string): string {
  const headers = { ...config.headers }
  if (token && !Object.keys(headers).some((key) => key.toLowerCase() === "authorization")) {
    headers.Authorization = `Bearer ${token}`
  }
  return encodeOtlpHeaders(headers)
}

/**
 * Registered ServiceAdapter for generic OTLP/HTTP collector.
 */
export const otlpAdapter: ServiceAdapter<OtlpAdapterConfig, OtlpSecrets> = {
  id: "otlp",
  name: "Generic OTLP/HTTP",
  category: "observability",
  packages: OTEL_PACKAGES,

  async promptOptions(): Promise<OtlpAdapterConfig> {
    const endpoint = await p.text({
      message: "OTLP/HTTP base endpoint",
      placeholder: "https://collector.example.com",
      validate: (value) => {
        try {
          new URL(value)
          return undefined
        } catch {
          return "Enter a valid URL"
        }
      },
    })
    if (p.isCancel(endpoint)) {
      p.cancel("Cancelled.")
      process.exit(0)
    }

    const serviceName = await p.text({
      message: "OTel service name",
      initialValue: "next-app",
      validate: (value) => value.length > 0 ? undefined : "Required",
    })
    if (p.isCancel(serviceName)) {
      p.cancel("Cancelled.")
      process.exit(0)
    }

    return {
      enabled: true,
      endpoint: String(endpoint),
      serviceName: String(serviceName),
      headers: {},
      deploymentEnvironment: "development",
      exportLogs: true,
      exportMetrics: true,
      captureConsoleLogs: true,
    }
  },

  async provision(config, masterToken): Promise<OtlpSecrets> {
    return OtlpSecretsSchema.parse({
      endpoint: config.endpoint,
      headers: headersForConfig(config, masterToken),
      serviceName: config.serviceName,
    })
  },

  async injectCode(targetDir, secrets, config): Promise<void> {
    injectOtelModule(targetDir)
    upsertEnvVars(targetDir, {
      OTEL_EXPORTER_OTLP_ENDPOINT: secrets.endpoint,
      OTEL_EXPORTER_OTLP_HEADERS: secrets.headers,
    })
    syncSharedOtlpEnv(targetDir, {
      serviceName: config.serviceName,
      serviceNamespace: config.serviceNamespace ?? "default",
      deploymentEnvironment: config.deploymentEnvironment,
      exportLogs: config.exportLogs,
      exportMetrics: config.exportMetrics,
      captureConsoleLogs: config.captureConsoleLogs,
    })
  },

  async validate(secrets, config): Promise<ValidationResult> {
    return postOtlpJsonSignals({
      endpoint: secrets.endpoint,
      headers: secrets.headers,
      name: "bootstrap-cli",
      serviceName: config.serviceName,
      proof: "generic-otlp",
      logs: config.exportLogs,
      metrics: config.exportMetrics,
    })
  },

  async getWalkthroughData(secrets, config): Promise<WalkthroughData> {
    return {
      resourceName: config.serviceName,
      dashboardUrl: otlpSignalUrl(secrets.endpoint, "traces"),
      liveStatus: {
        endpoint: secrets.endpoint,
        signals: {
          traces: true,
          logs: config.exportLogs,
          metrics: config.exportMetrics,
        },
      },
    }
  },
}
