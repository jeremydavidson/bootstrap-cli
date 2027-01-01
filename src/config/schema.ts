import { z } from "zod"

import { DEFAULT_AWS_REGION, DEFAULT_TURSO_AWS_LOCATION } from "./aws-region.js"

/**
 * Zod schema for high-level service categories used by adapters.
 */
export const ServiceCategorySchema = z.enum([
  "observability",
  "email",
  "sms",
  "analytics",
  "payments",
  "database",
  "uptime",
  "auth",
  "cache",
  "storage",
  "search",
])

/**
 * Category label for a third-party integration adapter.
 */
export type ServiceCategory = z.infer<typeof ServiceCategorySchema>

/**
 * Zod schema for supported service identifiers in bootstrap.config.json.
 */
export const ServiceIdSchema = z.enum([
  "sentry",
  "posthog",
  "resend",
  "brevo",
  "ses",
  "twilio",
  "telnyx",
  "betterstack",
  "turso",
  "grafana",
  "newrelic",
  "otlp",
  "clerk",
  "stripe",
  "neon",
  "supabase",
  "upstash",
  "better-auth",
  "datadog",
  "r2",
  "s3",
  "vercel-analytics",
  "algolia",
])

/**
 * Stable identifier for a supported vendor integration.
 */
export type ServiceId = z.infer<typeof ServiceIdSchema>

/**
 * Zod schema for e164 phone.
 */
const E164PhoneSchema = z.string().regex(
  /^\+[1-9]\d{7,14}$/,
  "Use E.164 format like +15551234567",
)

/**
 * Zod schema for Sentry project provisioning options.
 */
export const SentryServiceConfigSchema = z.object({
  enabled: z.boolean().default(true),
  mode: z.enum(["create", "existing"]).default("create"),
  orgSlug: z.string().min(1),
  teamSlug: z.string().min(1).optional(),
  projectName: z.string().min(1),
  projectSlug: z.string().min(1).optional(),
  platform: z.enum(["javascript-nextjs", "react-native", "javascript", "node"]).default("javascript-nextjs"),
})

/**
 * Sentry service settings from bootstrap.config.json.
 */
export type SentryServiceConfig = z.infer<typeof SentryServiceConfigSchema>

/**
 * Zod schema for PostHog project provisioning options.
 */
export const PostHogServiceConfigSchema = z.object({
  enabled: z.boolean().default(true),
  mode: z.enum(["create", "existing"]).default("create"),
  projectName: z.string().min(1),
  existingProjectId: z.union([z.string(), z.number()]).optional(),
  host: z.string().url().default("https://us.i.posthog.com"),
})

/**
 * PostHog service settings from bootstrap.config.json.
 */
export type PostHogServiceConfig = z.infer<typeof PostHogServiceConfigSchema>

/**
 * Zod schema for Resend domain and API key options.
 */
export const ResendServiceConfigSchema = z.object({
  enabled: z.boolean().default(true),
  domain: z.string().min(1),
  apiKeyName: z.string().min(1).default("bootstrap-cli"),
  testEmail: z.string().email().optional(),
})

/**
 * Resend service settings from bootstrap.config.json.
 */
export type ResendServiceConfig = z.infer<typeof ResendServiceConfigSchema>

/**
 * Zod schema for Brevo domain, sender, and Cloudflare DNS options.
 */
export const BrevoServiceConfigSchema = z.object({
  enabled: z.boolean().default(true),
  mode: z.enum(["create", "existing"]).default("create"),
  domain: z.string().min(1),
  fromEmail: z.string().email().optional(),
  fromName: z.string().min(1).default("Bootstrap"),
  testEmail: z.string().email().optional(),
  attemptAuthenticate: z.boolean().optional(),
  applyDnsViaCloudflare: z.boolean().default(true),
  cloudflareApiToken: z.string().min(1).optional(),
  brandedSubdomain: z.string().optional(),
})

/**
 * Brevo service settings from bootstrap.config.json.
 */
export type BrevoServiceConfig = z.infer<typeof BrevoServiceConfigSchema>

/**
 * Zod schema for Amazon SES domain, region, and AWS auth options.
 *
 * Setup auth (CLI provisioning) supports access keys, a named shared profile, or the
 * default credential provider chain. App auth (injected runtime) supports static
 * access keys or the default chain (IAM role / ambient credentials).
 */
export const SesServiceConfigSchema = z.object({
  enabled: z.boolean().default(true),
  mode: z.enum(["create", "existing"]).default("existing"),
  region: z.string().min(1).default(DEFAULT_AWS_REGION),
  domain: z.string().min(1),
  fromEmail: z.string().email().optional(),
  fromName: z.string().min(1).default("Bootstrap"),
  testEmail: z.string().email().optional(),
  setupAuthMode: z.enum(["accessKey", "profile", "default"]).default("default"),
  appAuthMode: z.enum(["accessKey", "default"]).default("accessKey"),
  profile: z.string().min(1).optional(),
  accessKeyId: z.string().min(1).optional(),
  sessionToken: z.string().min(1).optional(),
  applyDnsViaCloudflare: z.boolean().default(false),
  cloudflareApiToken: z.string().min(1).optional(),
})

/**
 * Amazon SES service settings from bootstrap.config.json.
 */
export type SesServiceConfig = z.infer<typeof SesServiceConfigSchema>

/**
 * Zod schema for Twilio account and phone number options.
 */
export const TwilioServiceConfigSchema = z.object({
  enabled: z.boolean().default(true),
  mode: z.enum(["create", "existing"]).default("existing"),
  accountSid: z.string().min(1).regex(/^AC[0-9a-fA-F]{32}$/, "Twilio Account SID looks like ACxxxxxxxx"),
  phoneNumber: E164PhoneSchema.optional(),
  areaCode: z.string().regex(/^\d{3}$/).optional(),
  countryCode: z.string().length(2).default("US"),
  friendlyName: z.string().min(1).default("bootstrap-cli"),
  testPhone: E164PhoneSchema.optional(),
})

/**
 * Twilio service settings from bootstrap.config.json.
 */
export type TwilioServiceConfig = z.infer<typeof TwilioServiceConfigSchema>

/**
 * Zod schema for Telnyx messaging profile and phone number options.
 */
export const TelnyxServiceConfigSchema = z.object({
  enabled: z.boolean().default(true),
  mode: z.enum(["create", "existing"]).default("existing"),
  phoneNumber: E164PhoneSchema.optional(),
  areaCode: z.string().regex(/^\d{3}$/).optional(),
  countryCode: z.string().length(2).default("US"),
  messagingProfileName: z.string().min(1).default("bootstrap-cli"),
  messagingProfileId: z.string().min(1).optional(),
  testPhone: E164PhoneSchema.optional(),
})

/**
 * Telnyx service settings from bootstrap.config.json.
 */
export type TelnyxServiceConfig = z.infer<typeof TelnyxServiceConfigSchema>

/**
 * Zod schema for Better Stack uptime monitor and app options.
 */
export const BetterStackServiceConfigSchema = z.object({
  enabled: z.boolean().default(true),
  monitorUrl: z.string().url(),
  monitorName: z.string().min(1),
  checkFrequency: z.number().int().positive().default(180),
  appName: z.string().min(1).optional(),
  teamName: z.string().min(1).optional(),
  dataRegion: z.enum(["us_west", "germany", "singapore"]).default("germany"),
})

/**
 * Better Stack service settings from bootstrap.config.json.
 */
export type BetterStackServiceConfig = z.infer<typeof BetterStackServiceConfigSchema>

/**
 * Zod schema for Turso organization and database options.
 */
export const TursoServiceConfigSchema = z.object({
  enabled: z.boolean().default(true),
  orgSlug: z.string().min(1),
  databaseName: z.string().min(1).regex(/^[a-z0-9-]+$/),
  group: z.string().min(1).default("default"),
  location: z.string().min(1).default(DEFAULT_TURSO_AWS_LOCATION),
})

/**
 * Turso service settings from bootstrap.config.json.
 */
export type TursoServiceConfig = z.infer<typeof TursoServiceConfigSchema>

/**
 * Zod schema for OpenTelemetry deployment environment labels.
 */
export const DeploymentEnvironmentSchema = z.enum([
  "development",
  "preview",
  "production",
])

/**
 * Deployment environment label written into OTel resource attributes.
 */
export type DeploymentEnvironment = z.infer<typeof DeploymentEnvironmentSchema>

/**
 * Zod schema for shared OpenTelemetry signal and resource options.
 */
export const OtelSignalsConfigSchema = z.object({
  serviceName: z.string().min(1).default("next-app"),
  serviceNamespace: z.string().min(1).optional(),
  deploymentEnvironment: DeploymentEnvironmentSchema.default("development"),
  exportLogs: z.boolean().default(true),
  exportMetrics: z.boolean().default(true),
  captureConsoleLogs: z.boolean().default(true),
})

/**
 * Shared OpenTelemetry signal toggles and service identity fields.
 */
export type OtelSignalsConfig = z.infer<typeof OtelSignalsConfigSchema>

/**
 * Zod schema for Grafana Cloud stack options plus shared OTel signals.
 */
export const GrafanaServiceConfigSchema = z.object({
  enabled: z.boolean().default(true),
  mode: z.enum(["create", "existing"]).default("existing"),
  orgSlug: z.string().min(1),
  stackSlug: z.string().min(1),
  region: z.string().min(1).default("us"),
}).merge(OtelSignalsConfigSchema)

/**
 * Grafana Cloud service settings from bootstrap.config.json.
 */
export type GrafanaServiceConfig = z.infer<typeof GrafanaServiceConfigSchema>

/**
 * Zod schema for New Relic account options plus shared OTel signals.
 */
export const NewRelicServiceConfigSchema = z.object({
  enabled: z.boolean().default(true),
  mode: z.enum(["create", "existing"]).default("existing"),
  accountId: z.coerce.number().int().positive(),
  region: z.enum(["us", "eu", "jp"]).default("us"),
}).merge(OtelSignalsConfigSchema)

/**
 * New Relic service settings from bootstrap.config.json.
 */
export type NewRelicServiceConfig = z.infer<typeof NewRelicServiceConfigSchema>

/**
 * Zod schema for a generic OTLP/HTTP collector endpoint plus shared OTel signals.
 */
export const OtlpServiceConfigSchema = z.object({
  enabled: z.boolean().default(true),
  endpoint: z.string().url(),
  headers: z.record(z.string(), z.string()).default({}),
}).merge(OtelSignalsConfigSchema)

/**
 * Generic OTLP service settings from bootstrap.config.json.
 */
export type OtlpServiceConfig = z.infer<typeof OtlpServiceConfigSchema>

/**
 * Zod schema for Clerk application and instance options.
 */
export const ClerkServiceConfigSchema = z.object({
  enabled: z.boolean().default(true),
  mode: z.enum(["create", "existing"]).default("create"),
  applicationName: z.string().min(1).default("bootstrap-cli"),
  applicationId: z.string().min(1).optional(),
  instanceId: z.string().min(1).optional(),
  domain: z.string().min(1).optional(),
  template: z.string().min(1).optional(),
  publishableKey: z.string().min(1).optional(),
})

/**
 * Clerk service settings from bootstrap.config.json.
 */
export type ClerkServiceConfig = z.infer<typeof ClerkServiceConfigSchema>

/**
 * Zod schema for Stripe account and optional catalog product options.
 */
export const StripeServiceConfigSchema = z.object({
  enabled: z.boolean().default(true),
  mode: z.enum(["existing", "create"]).default("existing"),
  publishableKey: z.string().min(1).optional(),
  productName: z.string().min(1).default("Bootstrap Product"),
  priceAmount: z.number().int().positive().default(1000),
  currency: z.string().regex(/^[a-z]{3}$/).default("usd"),
})

/**
 * Stripe service settings from bootstrap.config.json.
 */
export type StripeServiceConfig = z.infer<typeof StripeServiceConfigSchema>

/**
 * Zod schema for a Neon Postgres connection.
 */
export const NeonServiceConfigSchema = z.object({
  enabled: z.boolean().default(true),
  connectionString: z.string().url()
    .refine((value) => value.startsWith("postgres"), "Use a Postgres connection string")
    .optional(),
  databaseName: z.string().min(1).default("neondb"),
})

/**
 * Neon service settings from bootstrap.config.json.
 */
export type NeonServiceConfig = z.infer<typeof NeonServiceConfigSchema>

/**
 * Zod schema for a Supabase project and its browser/server keys.
 */
export const SupabaseServiceConfigSchema = z.object({
  enabled: z.boolean().default(true),
  projectRef: z.string().min(1),
  projectUrl: z.string().url()
    .refine((value) => value.startsWith("https://"), "Use an HTTPS Supabase URL"),
  anonKey: z.string().min(1),
})

/**
 * Supabase service settings from bootstrap.config.json.
 */
export type SupabaseServiceConfig = z.infer<typeof SupabaseServiceConfigSchema>

/**
 * Zod schema for an Upstash Redis REST database.
 */
export const UpstashServiceConfigSchema = z.object({
  enabled: z.boolean().default(true),
  restUrl: z.string().url()
    .refine((value) => value.startsWith("https://"), "Use an HTTPS Upstash REST URL"),
})

/**
 * Upstash service settings from bootstrap.config.json.
 */
export type UpstashServiceConfig = z.infer<typeof UpstashServiceConfigSchema>

/**
 * Zod schema for Better Auth application configuration.
 */
export const BetterAuthServiceConfigSchema = z.object({
  enabled: z.boolean().default(true),
  databaseUrl: z.string().url()
    .refine(
      (value) => value.startsWith("postgres://") || value.startsWith("postgresql://"),
      "Use a Postgres database URL",
    ),
  baseUrl: z.string().url().optional(),
  appName: z.string().min(1).default("Bootstrap App"),
})

/**
 * Better Auth service settings from bootstrap.config.json.
 */
export type BetterAuthServiceConfig = z.infer<typeof BetterAuthServiceConfigSchema>

/**
 * Zod schema for Datadog OTLP configuration.
 */
export const DatadogServiceConfigSchema = z.object({
  enabled: z.boolean().default(true),
  site: z.enum(["datadoghq.com", "datadoghq.eu", "us3.datadoghq.com", "us5.datadoghq.com", "ap1.datadoghq.com"]).default("datadoghq.com"),
}).merge(OtelSignalsConfigSchema)

/**
 * Datadog service settings from bootstrap.config.json.
 */
export type DatadogServiceConfig = z.infer<typeof DatadogServiceConfigSchema>

/**
 * Zod schema for a Cloudflare R2 bucket.
 */
export const R2ServiceConfigSchema = z.object({
  enabled: z.boolean().default(true),
  accountId: z.string().min(1),
  bucketName: z.string().min(3).max(63).regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/),
  endpoint: z.string().url()
    .refine((value) => value.startsWith("https://"), "Use an HTTPS R2 endpoint")
    .optional(),
})

/**
 * Cloudflare R2 service settings from bootstrap.config.json.
 */
export type R2ServiceConfig = z.infer<typeof R2ServiceConfigSchema>

/**
 * Zod schema for an AWS S3 bucket and credential modes.
 */
export const S3ServiceConfigSchema = z.object({
  enabled: z.boolean().default(true),
  bucketName: z.string().min(3).max(63)
    .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/),
  region: z.string().min(1).default(DEFAULT_AWS_REGION),
  setupAuthMode: z.enum(["accessKey", "profile", "default"]).default("default"),
  appAuthMode: z.enum(["accessKey", "default"]).default("default"),
  accessKeyId: z.string().min(1).optional(),
  profile: z.string().min(1).optional(),
}).superRefine((value, context) => {
  if (value.setupAuthMode === "profile" && !value.profile) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["profile"], message: "Required for profile setup" })
  }
  if (value.setupAuthMode === "accessKey" && !value.accessKeyId) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["accessKeyId"], message: "Required for access-key setup" })
  }
  if (value.appAuthMode === "accessKey" && value.setupAuthMode !== "accessKey") {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["appAuthMode"],
      message: "Requires access-key setup",
    })
  }
})

/**
 * AWS S3 service settings from bootstrap.config.json.
 */
export type S3ServiceConfig = z.infer<typeof S3ServiceConfigSchema>

/**
 * Zod schema for Vercel Analytics and Speed Insights injection.
 */
export const VercelAnalyticsServiceConfigSchema = z.object({
  enabled: z.boolean().default(true),
  analytics: z.boolean().default(true),
  speedInsights: z.boolean().default(true),
})

/**
 * Vercel Analytics and Speed Insights settings from bootstrap.config.json.
 */
export type VercelAnalyticsServiceConfig = z.infer<typeof VercelAnalyticsServiceConfigSchema>

/**
 * Zod schema for an existing Algolia application and search index.
 */
export const AlgoliaServiceConfigSchema = z.object({
  enabled: z.boolean().default(true),
  applicationId: z.string().min(1),
  indexName: z.string().min(1),
  searchOnlyApiKey: z.string().min(1),
})

/**
 * Algolia service settings from bootstrap.config.json.
 */
export type AlgoliaServiceConfig = z.infer<typeof AlgoliaServiceConfigSchema>

/**
 * Zod schema for optional per-service master API tokens.
 */
export const MasterTokensSchema = z.object({
  sentry: z.string().min(1).optional(),
  posthog: z.string().min(1).optional(),
  resend: z.string().min(1).optional(),
  brevo: z.string().min(1).optional(),
  ses: z.string().min(1).optional(),
  twilio: z.string().min(1).optional(),
  telnyx: z.string().min(1).optional(),
  betterstack: z.string().min(1).optional(),
  turso: z.string().min(1).optional(),
  grafana: z.string().min(1).optional(),
  newrelic: z.string().min(1).optional(),
  otlp: z.string().min(1).optional(),
  clerk: z.string().min(1).optional(),
  stripe: z.string().min(1).optional(),
  neon: z.string().min(1).optional(),
  supabase: z.string().min(1).optional(),
  upstash: z.string().min(1).optional(),
  "better-auth": z.string().min(1).optional(),
  datadog: z.string().min(1).optional(),
  r2: z.string().min(1).optional(),
  s3: z.string().min(1).optional(),
  "vercel-analytics": z.string().min(1).optional(),
  algolia: z.string().min(1).optional(),
})

/**
 * Optional master tokens keyed by service id.
 */
export type MasterTokens = z.infer<typeof MasterTokensSchema>

/**
 * Zod schema for the services block of bootstrap.config.json.
 */
export const ServicesConfigSchema = z.object({
  sentry: SentryServiceConfigSchema.optional(),
  posthog: PostHogServiceConfigSchema.optional(),
  resend: ResendServiceConfigSchema.optional(),
  brevo: BrevoServiceConfigSchema.optional(),
  ses: SesServiceConfigSchema.optional(),
  twilio: TwilioServiceConfigSchema.optional(),
  telnyx: TelnyxServiceConfigSchema.optional(),
  betterstack: BetterStackServiceConfigSchema.optional(),
  turso: TursoServiceConfigSchema.optional(),
  grafana: GrafanaServiceConfigSchema.optional(),
  newrelic: NewRelicServiceConfigSchema.optional(),
  otlp: OtlpServiceConfigSchema.optional(),
  clerk: ClerkServiceConfigSchema.optional(),
  stripe: StripeServiceConfigSchema.optional(),
  neon: NeonServiceConfigSchema.optional(),
  supabase: SupabaseServiceConfigSchema.optional(),
  upstash: UpstashServiceConfigSchema.optional(),
  "better-auth": BetterAuthServiceConfigSchema.optional(),
  datadog: DatadogServiceConfigSchema.optional(),
  r2: R2ServiceConfigSchema.optional(),
  s3: S3ServiceConfigSchema.optional(),
  "vercel-analytics": VercelAnalyticsServiceConfigSchema.optional(),
  algolia: AlgoliaServiceConfigSchema.optional(),
})

/**
 * Per-service configuration map used by the runner.
 */
export type ServicesConfig = z.infer<typeof ServicesConfigSchema>

/**
 * Zod schema for optional multi-cloud infrastructure scaffolding.
 */
export const InfraConfigSchema = z.object({
  enabled: z.boolean().default(false),
  iac: z.enum(["pulumi", "terraform", "cdk"]).default("pulumi"),
  cloud: z.enum(["aws", "gcp", "azure"]).default("aws"),
  runtime: z.enum(["serverless", "container"]).default("serverless"),
  database: z.enum(["auto", "none", "passthrough", "managed"]).default("auto"),
  location: z.string().min(1).optional(),
  domain: z.string().min(1).optional(),
})

export type InfraConfig = z.infer<typeof InfraConfigSchema>

/**
 * Zod schema for the full bootstrap.config.json document.
 */
export const BootstrapConfigSchema = z.object({
  targetDir: z.string().min(1),
  services: ServicesConfigSchema,
  tokens: MasterTokensSchema.optional(),
  infra: InfraConfigSchema.optional(),
  options: z.object({
    dryRun: z.boolean().default(false),
    skipValidation: z.boolean().default(false),
    walkthrough: z.boolean().default(false),
    injectTestHarness: z.boolean().default(false),
    packageManager: z.enum(["pnpm", "npm", "yarn", "bun"]).optional(),
    nextApps: z.array(z.string().min(1)).optional(),
    expoApps: z.array(z.string().min(1)).optional(),
    pulumiProjects: z.array(z.string().min(1)).optional(),
    pulumiStacks: z.array(z.string().min(1)).min(1).optional(),
    pulumiOverwrite: z.boolean().optional(),
    upgradeNext: z.boolean().default(false),
    allowUnsupportedNext: z.boolean().default(false),
  }).default({}),
})

/**
 * Parsed bootstrap configuration for a CLI run.
 */
export type BootstrapConfig = z.infer<typeof BootstrapConfigSchema>

/**
 * Zod schema for adapter validation outcomes.
 */
export const ValidationResultSchema = z.object({
  success: z.boolean(),
  details: z.string(),
})

/**
 * Result returned by an adapter's validate stage.
 */
export type ValidationResult = z.infer<typeof ValidationResultSchema>

/**
 * Zod schema for post-run walkthrough dashboard payloads.
 */
export const WalkthroughDataSchema = z.object({
  resourceName: z.string(),
  dashboardUrl: z.string().url(),
  liveStatus: z.record(z.string(), z.unknown()),
})

/**
 * Live resource summary shown in the terminal walkthrough.
 */
export type WalkthroughData = z.infer<typeof WalkthroughDataSchema>

/**
 * Parses and validates an unknown value as BootstrapConfig.
 *
 * @param input - Raw config object, typically from JSON.parse.
 * @returns Validated bootstrap configuration.
 * @throws {z.ZodError} When the input does not match BootstrapConfigSchema.
 */
export function parseBootstrapConfig(input: unknown): BootstrapConfig {
  return BootstrapConfigSchema.parse(input)
}
