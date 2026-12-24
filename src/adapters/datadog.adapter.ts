import type {
  DatadogServiceConfig,
  ValidationResult,
  WalkthroughData,
} from "../config/schema.js"
import { DatadogServiceConfigSchema } from "../config/schema.js"
import { upsertEnvVars } from "../engine/env.js"
import {
  encodeOtlpHeaders,
  injectOtelModule,
  OTEL_PACKAGES,
  postOtlpJsonSignals,
  syncSharedOtlpEnv,
} from "../engine/otel.js"
import type { ServiceAdapter } from "./base.js"

export const DatadogAdapterConfigSchema = DatadogServiceConfigSchema
export type DatadogAdapterConfig = DatadogServiceConfig

export interface DatadogSecrets {
  endpoint: string
  headers: string
  serviceName: string
}

function endpointForSite(site: DatadogAdapterConfig["site"]): string {
  return `https://otlp.${site}`
}

export const datadogAdapter: ServiceAdapter<DatadogAdapterConfig, DatadogSecrets> = {
  id: "datadog",
  name: "Datadog",
  category: "observability",
  packages: OTEL_PACKAGES,

  async promptOptions(): Promise<DatadogAdapterConfig> {
    return {
      enabled: true,
      site: "datadoghq.com",
      serviceName: "next-app",
      deploymentEnvironment: "development",
      exportLogs: true,
      exportMetrics: true,
      captureConsoleLogs: true,
    }
  },

  async provision(config, masterToken): Promise<DatadogSecrets> {
    if (!masterToken.trim()) {
      throw new Error("Datadog API key is empty")
    }
    return {
      endpoint: endpointForSite(config.site),
      headers: encodeOtlpHeaders({ "DD-API-KEY": masterToken.trim() }),
      serviceName: config.serviceName,
    }
  },

  async injectCode(targetDir, secrets, config): Promise<void> {
    injectOtelModule(targetDir)
    upsertEnvVars(targetDir, {
      DATADOG_OTLP_ENDPOINT: secrets.endpoint,
      DATADOG_OTLP_HEADERS: secrets.headers,
      OTEL_EXPORTER_OTLP_ENDPOINT: secrets.endpoint,
      OTEL_EXPORTER_OTLP_HEADERS: secrets.headers,
      DD_SITE: config.site,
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
      proof: "datadog-otlp",
      logs: config.exportLogs,
      metrics: config.exportMetrics,
    })
  },

  async getWalkthroughData(secrets, config): Promise<WalkthroughData> {
    return {
      resourceName: config.serviceName,
      dashboardUrl: "https://app.datadoghq.com",
      liveStatus: { endpoint: secrets.endpoint, serviceName: config.serviceName },
    }
  },
}
