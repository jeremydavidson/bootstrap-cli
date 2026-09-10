import { z } from "zod"

export const ServiceCategorySchema = z.enum([
  "observability",
  "email",
  "analytics",
  "auth",
  "database",
  "uptime",
])

export type ServiceCategory = z.infer<typeof ServiceCategorySchema>

export const ServiceIdSchema = z.enum([
  "sentry",
  "posthog",
  "resend",
  "brevo",
  "betterstack",
  "turso",
  "grafana",
  "newrelic",
])

export type ServiceId = z.infer<typeof ServiceIdSchema>

export const SentryServiceConfigSchema = z.object({
  enabled: z.boolean().default(true),
  mode: z.enum(["create", "existing"]).default("create"),
  orgSlug: z.string().min(1),
  teamSlug: z.string().min(1).optional(),
  projectName: z.string().min(1),
  projectSlug: z.string().min(1).optional(),
  platform: z.enum(["javascript-nextjs", "javascript", "node"]).default("javascript-nextjs"),
})

export const PostHogServiceConfigSchema = z.object({
  enabled: z.boolean().default(true),
  mode: z.enum(["create", "existing"]).default("create"),
  projectName: z.string().min(1),
  existingProjectId: z.union([z.string(), z.number()]).optional(),
  host: z.string().url().default("https://us.i.posthog.com"),
})

export const ResendServiceConfigSchema = z.object({
  enabled: z.boolean().default(true),
  domain: z.string().min(1),
  apiKeyName: z.string().min(1).default("bootstrap-cli"),
  testEmail: z.string().email().optional(),
})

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

export const BetterStackServiceConfigSchema = z.object({
  enabled: z.boolean().default(true),
  monitorUrl: z.string().url(),
  monitorName: z.string().min(1),
  checkFrequency: z.number().int().positive().default(180),
  appName: z.string().min(1).optional(),
  teamName: z.string().min(1).optional(),
  dataRegion: z.enum(["us_west", "germany", "singapore"]).default("germany"),
})

export const TursoServiceConfigSchema = z.object({
  enabled: z.boolean().default(true),
  orgSlug: z.string().min(1),
  databaseName: z.string().min(1).regex(/^[a-z0-9-]+$/),
  group: z.string().min(1).default("default"),
  location: z.string().min(1).default("aws-us-east-1"),
})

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

export const MasterTokensSchema = z.object({
  sentry: z.string().min(1).optional(),
  posthog: z.string().min(1).optional(),
  resend: z.string().min(1).optional(),
  brevo: z.string().min(1).optional(),
  betterstack: z.string().min(1).optional(),
  turso: z.string().min(1).optional(),
  grafana: z.string().min(1).optional(),
  newrelic: z.string().min(1).optional(),
})

export type MasterTokens = z.infer<typeof MasterTokensSchema>

export const ServicesConfigSchema = z.object({
  sentry: SentryServiceConfigSchema.optional(),
  posthog: PostHogServiceConfigSchema.optional(),
  resend: ResendServiceConfigSchema.optional(),
  brevo: BrevoServiceConfigSchema.optional(),
  betterstack: BetterStackServiceConfigSchema.optional(),
  turso: TursoServiceConfigSchema.optional(),
  grafana: GrafanaServiceConfigSchema.optional(),
  newrelic: NewRelicServiceConfigSchema.optional(),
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
