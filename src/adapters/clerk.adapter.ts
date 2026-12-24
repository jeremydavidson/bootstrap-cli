import { existsSync, readFileSync } from "node:fs"

import { z } from "zod"

import type {
  ClerkServiceConfig,
  ValidationResult,
  WalkthroughData,
} from "../config/schema.js"
import { ClerkServiceConfigSchema } from "../config/schema.js"
import { writeBoilerplate } from "../engine/ast.js"
import { upsertEnvVars } from "../engine/env.js"
import { fetchJson, HttpError } from "../engine/http.js"
import { logger } from "../ui/logger.js"
import type { ServiceAdapter } from "./base.js"

const CLERK_API = "https://api.clerk.com/v1"

/**
 * Zod schema for a Clerk platform instance.
 */
const ClerkInstanceSchema = z.object({
  instance_id: z.string().optional(),
  environment_type: z.enum(["development", "production"]).optional(),
  secret_key: z.string().optional(),
  publishable_key: z.string().optional(),
  frontend_api_url: z.string().optional(),
}).passthrough()

/**
 * Zod schema for a Clerk platform application.
 */
const ClerkApplicationSchema = z.object({
  application_id: z.string().optional(),
  name: z.string().optional(),
  instances: z.array(ClerkInstanceSchema).default([]),
}).passthrough()

/**
 * Zod schema for a list of Clerk platform applications.
 */
const ClerkApplicationListSchema = z.union([
  z.array(ClerkApplicationSchema),
  z.object({ data: z.array(ClerkApplicationSchema) }).passthrough(),
])

/**
 * Zod schema for an unclaimed, accountless Clerk application.
 */
const ClerkAccountlessApplicationSchema = z.object({
  publishable_key: z.string(),
  secret_key: z.string(),
  claim_url: z.string().url().optional(),
  api_keys_url: z.string().url().optional(),
}).passthrough()

/**
 * Runtime configuration for the Clerk adapter.
 */
export const ClerkAdapterConfigSchema = ClerkServiceConfigSchema

/**
 * Runtime configuration for Clerk.
 */
export type ClerkAdapterConfig = ClerkServiceConfig

/**
 * Secrets produced by Clerk application provisioning.
 */
export interface ClerkSecrets {
  applicationId?: string
  instanceId?: string
  publishableKey: string
  secretKey: string
  frontendApiUrl?: string
  apiToken: string
  claimUrl?: string
}

function headers(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  }
}

async function createAccountlessApplication(
  config: ClerkAdapterConfig,
): Promise<z.infer<typeof ClerkAccountlessApplicationSchema>> {
  const body = new URLSearchParams({
    source: "bootstrap-cli",
    ...(config.template ? { template: config.template } : {}),
  })
  const response = await fetch(`${CLERK_API}/accountless_applications`, {
    method: "POST",
    headers: {
      "Clerk-Framework": "nextjs",
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
  })
  const text = await response.text()
  if (!response.ok) {
    throw new HttpError(response.status, text, `${CLERK_API}/accountless_applications`)
  }
  return ClerkAccountlessApplicationSchema.parse(JSON.parse(text))
}

function instanceFromApplication(
  application: z.infer<typeof ClerkApplicationSchema>,
  instanceId?: string,
): z.infer<typeof ClerkInstanceSchema> {
  const instance = instanceId
    ? application.instances.find((item) => item.instance_id === instanceId)
    : application.instances.find((item) => item.environment_type === "development")
      ?? application.instances[0]
  if (!instance) {
    throw new Error("Clerk application has no usable instance")
  }
  return instance
}

function buildSecrets(
  application: z.infer<typeof ClerkApplicationSchema>,
  instance: z.infer<typeof ClerkInstanceSchema>,
  apiToken: string,
  configuredPublishableKey?: string,
): ClerkSecrets {
  const publishableKey = instance.publishable_key ?? configuredPublishableKey
  const secretKey = instance.secret_key
  if (!publishableKey || !secretKey) {
    throw new Error(
      "Clerk instance did not return both publishable_key and secret_key",
    )
  }
  return {
    applicationId: application.application_id,
    instanceId: instance.instance_id,
    publishableKey,
    secretKey,
    frontendApiUrl: instance.frontend_api_url,
    apiToken,
  }
}

async function findExistingApplication(
  token: string,
  name: string,
): Promise<z.infer<typeof ClerkApplicationSchema> | undefined> {
  try {
    const applications = await fetchJson<z.infer<typeof ClerkApplicationListSchema>>(
      `${CLERK_API}/platform/applications?limit=100`,
      {
        headers: headers(token),
        schema: ClerkApplicationListSchema,
      },
    )
    const list = Array.isArray(applications) ? applications : applications.data
    const match = list.find((application) => application.name === name)
    if (!match?.application_id) {
      return undefined
    }
    return fetchJson<z.infer<typeof ClerkApplicationSchema>>(
      `${CLERK_API}/platform/applications/${encodeURIComponent(match.application_id)}?include_secret_keys=true`,
      {
        headers: headers(token),
        schema: ClerkApplicationSchema,
      },
    )
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) {
      return undefined
    }
    throw error
  }
}

/**
 * Adapter implementation for Clerk authentication.
 */
export class ClerkAdapter
implements ServiceAdapter<ClerkAdapterConfig, ClerkSecrets> {
  readonly id = "clerk"
  readonly name = "Clerk"
  readonly category = "auth" as const
  readonly packages = ["@clerk/nextjs"]

  async promptOptions(): Promise<ClerkAdapterConfig> {
    const { select, text } = await import("@clack/prompts")
    const mode = await select({
      message: "Clerk application setup",
      options: [
        { value: "create", label: "Create a new application" },
        { value: "existing", label: "Use an existing application" },
      ],
    })
    if (typeof mode !== "string") {
      throw new Error("Cancelled")
    }
    const applicationName = await text({
      message: "Clerk application name",
      initialValue: "bootstrap-cli",
      validate: (value) => (value ? undefined : "Required"),
    })
    if (typeof applicationName !== "string") {
      throw new Error("Cancelled")
    }
    const applicationId = mode === "existing"
      ? await text({
        message: "Existing Clerk application ID (optional)",
        placeholder: "Leave blank to use the first application",
      })
      : undefined
    if (applicationId !== undefined && typeof applicationId !== "string") {
      throw new Error("Cancelled")
    }
    return {
      enabled: true,
      mode: mode as ClerkAdapterConfig["mode"],
      applicationName,
      applicationId: applicationId || undefined,
    }
  }

  async provision(
    config: ClerkAdapterConfig,
    masterToken: string,
  ): Promise<ClerkSecrets> {
    const token = masterToken.trim()
    if (!token && config.mode === "create") {
      return this.provisionAccountless(config)
    }
    if (!token) {
      throw new Error("Clerk platform token is empty")
    }
    if (config.mode === "existing") {
      return this.provisionExisting(config, token)
    }
    logger.info(`Provisioning Clerk application "${config.applicationName}"…`)
    try {
      const existing = await findExistingApplication(token, config.applicationName)
      if (existing) {
        const instance = instanceFromApplication(existing, config.instanceId)
        logger.success(`Reusing Clerk application: ${existing.name ?? config.applicationName}`)
        return buildSecrets(existing, instance, token, config.publishableKey)
      }
      const application = await fetchJson<z.infer<typeof ClerkApplicationSchema>>(
        `${CLERK_API}/platform/applications`,
        {
          method: "POST",
          headers: headers(token),
          body: {
            name: config.applicationName,
            ...(config.domain ? { domain: config.domain } : {}),
            ...(config.template ? { template: config.template } : {}),
            environment_types: ["development"],
          },
          schema: ClerkApplicationSchema,
        },
      )
      const instance = instanceFromApplication(application)
      logger.success(`Clerk application ready: ${application.name ?? config.applicationName}`)
      return buildSecrets(application, instance, token, config.publishableKey)
    } catch (error) {
      if (!(error instanceof HttpError) || ![401, 403, 404].includes(error.status)) {
        throw error
      }
      const application = await createAccountlessApplication(config)
      return {
        publishableKey: application.publishable_key,
        secretKey: application.secret_key,
        apiToken: application.secret_key,
        claimUrl: application.claim_url,
      }
    }
  }

  private async provisionAccountless(
    config: ClerkAdapterConfig,
  ): Promise<ClerkSecrets> {
    const application = await createAccountlessApplication(config)
    return {
      publishableKey: application.publishable_key,
      secretKey: application.secret_key,
      apiToken: application.secret_key,
      claimUrl: application.claim_url,
    }
  }

  private async provisionExisting(
    config: ClerkAdapterConfig,
    token: string,
  ): Promise<ClerkSecrets> {
    if (config.applicationId) {
      const application = await fetchJson<z.infer<typeof ClerkApplicationSchema>>(
        `${CLERK_API}/platform/applications/${encodeURIComponent(config.applicationId)}?include_secret_keys=true`,
        {
          headers: headers(token),
          schema: ClerkApplicationSchema,
        },
      )
      return buildSecrets(
        application,
        instanceFromApplication(application, config.instanceId),
        token,
        config.publishableKey,
      )
    }
    const instance = await fetchJson<z.infer<typeof ClerkInstanceSchema>>(
      `${CLERK_API}/instance`,
      {
        headers: headers(token),
        schema: ClerkInstanceSchema,
      },
    )
    return buildSecrets(
      { instances: [] },
      {
        ...instance,
        instance_id: config.instanceId ?? instance.instance_id,
        publishable_key: instance.publishable_key ?? config.publishableKey,
        secret_key: instance.secret_key ?? token,
      },
      token,
      config.publishableKey,
    )
  }

  async injectCode(
    targetDir: string,
    secrets: ClerkSecrets,
    _config: ClerkAdapterConfig,
  ): Promise<void> {
    upsertEnvVars(targetDir, {
      NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: secrets.publishableKey,
      CLERK_SECRET_KEY: secrets.secretKey,
    })
    const middlewarePath = existsSync(`${targetDir}/proxy.ts`) ? "proxy.ts" : "middleware.ts"
    const fullMiddlewarePath = `${targetDir}/${middlewarePath}`
    if (existsSync(fullMiddlewarePath)) {
      const existing = readFileSync(fullMiddlewarePath, "utf8")
      if (!existing.includes("clerkMiddleware")) {
        throw new Error(
          `${middlewarePath} already exists; merge clerkMiddleware into it manually to preserve existing auth logic`,
        )
      }
      return
    }
    writeBoilerplate(
      targetDir,
      middlewarePath,
      `import { clerkMiddleware } from "@clerk/nextjs/server"

export default clerkMiddleware()

export const config = {
  matcher: ["/((?!.*\\\\..*|_next).*)", "/", "/(api|trpc)(.*)"],
}
`,
      true,
    )
  }

  async validate(
    secrets: ClerkSecrets,
    _config: ClerkAdapterConfig,
  ): Promise<ValidationResult> {
    try {
      const instance = await fetchJson<{ id?: string; object?: string }>(
        `${CLERK_API}/instance`,
        {
          headers: headers(secrets.secretKey),
        },
      )
      return {
        success: Boolean(instance.id || instance.object),
        details: instance.id
          ? `Verified Clerk instance ${instance.id} is reachable`
          : "Clerk instance is reachable",
      }
    } catch (error) {
      return {
        success: false,
        details: error instanceof Error ? error.message : String(error),
      }
    }
  }

  async getWalkthroughData(
    secrets: ClerkSecrets,
    _config: ClerkAdapterConfig,
  ): Promise<WalkthroughData> {
    return {
      resourceName: secrets.applicationId ?? secrets.instanceId ?? "Clerk instance",
      dashboardUrl: "https://dashboard.clerk.com",
      liveStatus: {
        applicationId: secrets.applicationId,
        instanceId: secrets.instanceId,
        publishableKey: secrets.publishableKey,
        frontendApiUrl: secrets.frontendApiUrl,
        claimUrl: secrets.claimUrl,
      },
    }
  }
}

/**
 * Registered ServiceAdapter for Clerk authentication.
 */
export const clerkAdapter = new ClerkAdapter()
