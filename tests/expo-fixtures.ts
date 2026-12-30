import { getAdapter } from "../src/adapters/index.js"
import type { ServiceId } from "../src/config/schema.js"
import type { ProvisionedService } from "../src/engine/stage.js"

const fake = (name: string): string => `fake-${name}`

const otel = {
  serviceName: "demo",
  serviceNamespace: "demo",
  deploymentEnvironment: "development",
  exportLogs: true,
  exportMetrics: true,
  captureConsoleLogs: true,
}

const fixtures: Record<ServiceId, { config: Record<string, unknown>; secrets: Record<string, unknown> }> = {
  sentry: {
    config: {},
    secrets: { dsn: "https://public@sentry.example.com/1", orgSlug: "acme", projectSlug: "demo" },
  },
  posthog: { config: {}, secrets: { apiKey: fake("posthog"), host: "https://posthog.example.com", projectId: "1" } },
  resend: { config: {}, secrets: { apiKey: fake("resend"), domainName: "example.com" } },
  brevo: {
    config: { fromName: "Demo" },
    secrets: { apiKey: fake("brevo"), domainName: "example.com", domainId: "1", dnsRecords: [] },
  },
  ses: {
    config: { fromName: "Demo" },
    secrets: {
      region: "us-east-1",
      domain: "example.com",
      fromEmail: "hello@example.com",
      setupAuthMode: "default",
      appAuthMode: "default",
      dkimTokens: [],
    },
  },
  twilio: { config: {}, secrets: { accountSid: fake("sid"), authToken: fake("twilio"), phoneNumber: "+15555550100" } },
  telnyx: {
    config: {},
    secrets: { apiKey: fake("telnyx"), phoneNumber: "+15555550100", messagingProfileId: "1" },
  },
  betterstack: {
    config: {},
    secrets: {
      monitorId: "1",
      monitorUrl: "https://example.com",
      sourceId: "2",
      sourceToken: fake("source"),
      ingestingHost: "logs.example.com",
      applicationId: "3",
      jsTagToken: fake("tag"),
    },
  },
  turso: { config: {}, secrets: { databaseUrl: "libsql://demo.example.com", authToken: fake("turso") } },
  grafana: {
    config: otel,
    secrets: {
      otlpEndpoint: "https://otlp.example.com",
      otlpHeaders: "Authorization=fake",
      instanceId: "1",
      stackSlug: "demo",
      stackUrl: "https://demo.example.com",
      orgSlug: "acme",
    },
  },
  newrelic: {
    config: otel,
    secrets: {
      otlpEndpoint: "https://otlp.example.com",
      otlpHeaders: "api-key=fake",
      licenseKey: fake("license"),
      accountId: 1,
    },
  },
  otlp: { config: otel, secrets: { endpoint: "https://otlp.example.com", headers: "x-demo=fake" } },
  clerk: { config: {}, secrets: { publishableKey: fake("publishable"), secretKey: fake("clerk") } },
  stripe: { config: {}, secrets: { secretKey: fake("stripe"), publishableKey: fake("publishable") } },
  neon: { config: {}, secrets: { connectionString: "postgres://user@localhost:5432/demo", databaseName: "demo" } },
  supabase: {
    config: {},
    secrets: {
      projectRef: "demo",
      projectUrl: "https://demo.supabase.example.com",
      anonKey: fake("anon"),
      serviceRoleKey: fake("service"),
    },
  },
  upstash: { config: {}, secrets: { restUrl: "https://redis.example.com", restToken: fake("upstash") } },
  "better-auth": {
    config: { appName: "Demo" },
    secrets: {
      databaseUrl: "postgres://user@localhost:5432/demo",
      secret: fake("auth"),
      baseUrl: "https://auth.example.com",
    },
  },
  datadog: {
    config: { ...otel, site: "datadoghq.com" },
    secrets: { endpoint: "https://otlp.example.com", headers: "dd-api-key=fake" },
  },
  r2: {
    config: {},
    secrets: { apiToken: fake("r2"), accountId: "1", bucketName: "demo", endpoint: "https://r2.example.com" },
  },
  s3: { config: {}, secrets: { region: "us-east-1", bucketName: "demo", appAuthMode: "default" } },
  "vercel-analytics": { config: {}, secrets: { analytics: true, speedInsights: true } },
  algolia: { config: {}, secrets: { applicationId: "APP", indexName: "demo", searchOnlyApiKey: fake("search") } },
}

export function provisioned(...ids: ServiceId[]): ProvisionedService[] {
  const wanted = ids.length > 0 ? ids : (Object.keys(fixtures) as ServiceId[])
  return wanted.map((id) => ({ id, adapter: getAdapter(id), ...fixtures[id] }))
}
