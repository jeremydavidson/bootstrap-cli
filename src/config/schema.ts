import { z } from "zod"

export const ServiceCategorySchema = z.enum([
  "observability",
  "email",
  "sms",
  "analytics",
  "database",
  "uptime",
])

export type ServiceCategory = z.infer<typeof ServiceCategorySchema>

export const ServiceIdSchema = z.enum([
  "sentry",
  "posthog",
  "resend",
  "brevo",
  "twilio",
  "telnyx",
  "betterstack",
  "turso",
  "grafana",
  "newrelic",
  "otlp",
])

export type ServiceId = z.infer<typeof ServiceIdSchema>

const E164PhoneSchema = z.string().regex(
  /^\+[1-9]\d{7,14}$/,
  "Use E.164 format like +15551234567",
)

export const SentryServiceConfigSchema = z.object({
  enabled: z.boolean().default(true),
  mode: z.enum(["create", "existing"]).default("create"),
  orgSlug: z.string().min(1),
  teamSlug: z.string().min(1).optional(),
  projectName: z.string().min(1),
  projectSlug: z.string().min(1).optional(),
  platform: z.enum(["javascript-nextjs", "javascript", "node"]).default("javascript-nextjs"),
})
export type SentryServiceConfig = z.infer<typeof SentryServiceConfigSchema>

export const PostHogServiceConfigSchema = z.object({
  enabled: z.boolean().default(true),
  mode: z.enum(["create", "existing"]).default("create"),
  projectName: z.string().min(1),
  existingProjectId: z.union([z.string(), z.number()]).optional(),
  host: z.string().url().default("https://us.i.posthog.com"),
})
export type PostHogServiceConfig = z.infer<typeof PostHogServiceConfigSchema>

export const ResendServiceConfigSchema = z.object({
  enabled: z.boolean().default(true),
  domain: z.string().min(1),
  apiKeyName: z.string().min(1).default("bootstrap-cli"),
  testEmail: z.string().email().optional(),
})
export type ResendServiceConfig = z.infer<typeof ResendServiceConfigSchema>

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
export type BrevoServiceConfig = z.infer<typeof BrevoServiceConfigSchema>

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
export type TwilioServiceConfig = z.infer<typeof TwilioServiceConfigSchema>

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
export type TelnyxServiceConfig = z.infer<typeof TelnyxServiceConfigSchema>

export const BetterStackServiceConfigSchema = z.object({
  enabled: z.boolean().default(true),
  monitorUrl: z.string().url(),
  monitorName: z.string().min(1),
  checkFrequency: z.number().int().positive().default(180),
  appName: z.string().min(1).optional(),
  teamName: z.string().min(1).optional(),
  dataRegion: z.enum(["us_west", "germany", "singapore"]).default("germany"),
})
export type BetterStackServiceConfig = z.infer<typeof BetterStackServiceConfigSchema>

export const TursoServiceConfigSchema = z.object({
  enabled: z.boolean().default(true),
  orgSlug: z.string().min(1),
  databaseName: z.string().min(1).regex(/^[a-z0-9-]+$/),
  group: z.string().min(1).default("default"),
  location: z.string().min(1).default("aws-us-east-1"),
})
export type TursoServiceConfig = z.infer<typeof TursoServiceConfigSchema>

export const DeploymentEnvironmentSchema = z.enum([
  "development",
  "preview",
  "production",
])

export type DeploymentEnvironment = z.infer<typeof DeploymentEnvironmentSchema>

export const OtelSignalsConfigSchema = z.object({
  serviceName: z.string().min(1).default("next-app"),
  serviceNamespace: z.string().min(1).optional(),
  deploymentEnvironment: DeploymentEnvironmentSchema.default("development"),
  exportLogs: z.boolean().default(true),
  exportMetrics: z.boolean().default(true),
  captureConsoleLogs: z.boolean().default(true),
})

export type OtelSignalsConfig = z.infer<typeof OtelSignalsConfigSchema>

export const GrafanaServiceConfigSchema = z.object({
  enabled: z.boolean().default(true),
  mode: z.enum(["create", "existing"]).default("existing"),
  orgSlug: z.string().min(1),
  stackSlug: z.string().min(1),
  region: z.string().min(1).default("us"),
}).merge(OtelSignalsConfigSchema)

export const NewRelicServiceConfigSchema = z.object({
  enabled: z.boolean().default(true),
  mode: z.enum(["create", "existing"]).default("existing"),
  accountId: z.coerce.number().int().positive(),
  region: z.enum(["us", "eu", "jp"]).default("us"),
}).merge(OtelSignalsConfigSchema)

export const OtlpServiceConfigSchema = z.object({
  enabled: z.boolean().default(true),
  endpoint: z.string().url(),
  headers: z.record(z.string()).default({}),
}).merge(OtelSignalsConfigSchema)

export type OtlpServiceConfig = z.infer<typeof OtlpServiceConfigSchema>

export const MasterTokensSchema = z.object({
  sentry: z.string().min(1).optional(),
  posthog: z.string().min(1).optional(),
  resend: z.string().min(1).optional(),
  brevo: z.string().min(1).optional(),
  twilio: z.string().min(1).optional(),
  telnyx: z.string().min(1).optional(),
  betterstack: z.string().min(1).optional(),
  turso: z.string().min(1).optional(),
  grafana: z.string().min(1).optional(),
  newrelic: z.string().min(1).optional(),
  otlp: z.string().min(1).optional(),
})

export type MasterTokens = z.infer<typeof MasterTokensSchema>

export const ServicesConfigSchema = z.object({
  sentry: SentryServiceConfigSchema.optional(),
  posthog: PostHogServiceConfigSchema.optional(),
  resend: ResendServiceConfigSchema.optional(),
  brevo: BrevoServiceConfigSchema.optional(),
  twilio: TwilioServiceConfigSchema.optional(),
  telnyx: TelnyxServiceConfigSchema.optional(),
  betterstack: BetterStackServiceConfigSchema.optional(),
  turso: TursoServiceConfigSchema.optional(),
  grafana: GrafanaServiceConfigSchema.optional(),
  newrelic: NewRelicServiceConfigSchema.optional(),
  otlp: OtlpServiceConfigSchema.optional(),
})

export type ServicesConfig = z.infer<typeof ServicesConfigSchema>

export const BootstrapConfigSchema = z.object({
  targetDir: z.string().min(1),
  services: ServicesConfigSchema,
  tokens: MasterTokensSchema.optional(),
  options: z.object({
    dryRun: z.boolean().default(false),
    skipValidation: z.boolean().default(false),
    walkthrough: z.boolean().default(false),
    injectTestHarness: z.boolean().default(false),
    packageManager: z.enum(["pnpm", "npm", "yarn", "bun"]).optional(),
    nextApps: z.array(z.string().min(1)).optional(),
    upgradeNext: z.boolean().default(false),
    allowUnsupportedNext: z.boolean().default(false),
  }).default({}),
})

export type BootstrapConfig = z.infer<typeof BootstrapConfigSchema>

export const ValidationResultSchema = z.object({
  success: z.boolean(),
  details: z.string(),
})

export type ValidationResult = z.infer<typeof ValidationResultSchema>

export const WalkthroughDataSchema = z.object({
  resourceName: z.string(),
  dashboardUrl: z.string().url(),
  liveStatus: z.record(z.unknown()),
})

export type WalkthroughData = z.infer<typeof WalkthroughDataSchema>

export function parseBootstrapConfig(input: unknown): BootstrapConfig {
  return BootstrapConfigSchema.parse(input)
}
