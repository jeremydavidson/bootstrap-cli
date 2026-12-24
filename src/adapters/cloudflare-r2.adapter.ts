import { z } from "zod"

import type {
  CloudflareR2ServiceConfig,
  ValidationResult,
  WalkthroughData,
} from "../config/schema.js"
import { CloudflareR2ServiceConfigSchema } from "../config/schema.js"
import { writeBoilerplate } from "../engine/ast.js"
import {
  existingCloudflareApiToken,
  promptCloudflareApiToken,
} from "../engine/cloudflare-dns.js"
import { upsertEnvVars } from "../engine/env.js"
import { fetchJson,HttpError } from "../engine/http.js"
import { logger } from "../ui/logger.js"
import type { ServiceAdapter } from "./base.js"

const CLOUDFLARE_API = "https://api.cloudflare.com/client/v4"

const CloudflareEnvelopeSchema = z.object({
  success: z.boolean(),
  errors: z.array(z.object({ message: z.string().optional() })).default([]),
  result: z.unknown().optional(),
})

export const CloudflareR2AdapterConfigSchema = CloudflareR2ServiceConfigSchema
export type CloudflareR2AdapterConfig = CloudflareR2ServiceConfig

export interface CloudflareR2Secrets {
  accountId: string
  bucketName: string
  apiToken: string
  endpoint: string
  jurisdiction: CloudflareR2ServiceConfig["jurisdiction"]
}

function apiHeaders(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` }
}

function bucketUrl(accountId: string, bucketName: string): string {
  return `${CLOUDFLARE_API}/accounts/${accountId}/r2/buckets/${encodeURIComponent(bucketName)}`
}

async function ensureBucket(
  config: CloudflareR2AdapterConfig,
  token: string,
): Promise<void> {
  const url = `${CLOUDFLARE_API}/accounts/${config.accountId}/r2/buckets`
  try {
    const response = await fetchJson<z.infer<typeof CloudflareEnvelopeSchema>>(url, {
      method: "POST",
      headers: apiHeaders(token),
      body: {
        name: config.bucketName,
        ...(config.locationHint ? { locationHint: config.locationHint } : {}),
        storageClass: config.storageClass,
      },
      schema: CloudflareEnvelopeSchema,
    })
    if (!response.success) {
      throw new Error(response.errors.map((error) => error.message).filter(Boolean).join("; ")
        || "Cloudflare R2 bucket creation failed")
    }
  } catch (error) {
    if (!(error instanceof HttpError) || error.status !== 409) {
      throw error
    }
    await fetchJson<z.infer<typeof CloudflareEnvelopeSchema>>(bucketUrl(
      config.accountId,
      config.bucketName,
    ), {
      headers: apiHeaders(token),
      schema: CloudflareEnvelopeSchema,
    })
    logger.info(`Using existing Cloudflare R2 bucket "${config.bucketName}"`)
  }
}

async function requestObject(
  secrets: CloudflareR2Secrets,
  key: string,
  init: RequestInit = {},
): Promise<Response> {
  const objectUrl = `${secrets.endpoint}/accounts/${secrets.accountId}/r2/buckets/`
    + `${encodeURIComponent(secrets.bucketName)}/objects/${key.split("/").map(encodeURIComponent).join("/")}`
  return fetch(objectUrl, {
    ...init,
    headers: {
      ...apiHeaders(secrets.apiToken),
      ...(secrets.jurisdiction !== "default"
        ? { "cf-r2-jurisdiction": secrets.jurisdiction }
        : {}),
      ...init.headers,
    },
  })
}

/**
 * Adapter for provisioning and using a Cloudflare R2 bucket through the
 * Cloudflare REST object API. The same R2 API token is kept server-side.
 */
export class CloudflareR2Adapter
implements ServiceAdapter<CloudflareR2AdapterConfig, CloudflareR2Secrets> {
  readonly id = "cloudflare-r2"
  readonly name = "Cloudflare R2"
  readonly category = "database" as const
  readonly packages: string[] = []

  async promptOptions(): Promise<CloudflareR2AdapterConfig> {
    const { text, select } = await import("@clack/prompts")
    const accountId = await text({
      message: "Cloudflare account ID",
      validate: (value) => /^[a-f0-9]{32}$/i.test(value)
        ? undefined
        : "Use a 32-character Cloudflare account ID",
    })
    const bucketName = await text({
      message: "R2 bucket name",
      placeholder: "my-app-assets",
      validate: (value) => CloudflareR2ServiceConfigSchema.shape.bucketName.safeParse(value).success
        ? undefined
        : "Use 3-64 lowercase letters, numbers, and hyphens",
    })
    const jurisdiction = await select({
      message: "R2 jurisdiction",
      options: [
        { value: "default", label: "Default" },
        { value: "eu", label: "European Union" },
        { value: "us", label: "United States" },
        { value: "fedramp", label: "FedRAMP" },
        { value: "fedramp-high", label: "FedRAMP High" },
      ],
      initialValue: "default",
    })
    if (![accountId, bucketName, jurisdiction].every((value) => typeof value === "string")) {
      throw new Error("Cancelled")
    }
    return {
      enabled: true,
      accountId: accountId as string,
      bucketName: bucketName as string,
      jurisdiction: jurisdiction as CloudflareR2AdapterConfig["jurisdiction"],
      storageClass: "Standard",
    }
  }

  async promptMasterToken(): Promise<string> {
    const token = await promptCloudflareApiToken(existingCloudflareApiToken())
    if (!token) {
      throw new Error("Cloudflare R2 API token is required")
    }
    return token
  }

  async provision(
    config: CloudflareR2AdapterConfig,
    masterToken: string,
  ): Promise<CloudflareR2Secrets> {
    const apiToken = masterToken.trim()
    if (!apiToken) {
      throw new Error("Cloudflare R2 API token is empty")
    }
    await ensureBucket(config, apiToken)
    logger.success(`Cloudflare R2 bucket ready: ${config.bucketName}`)
    return {
      accountId: config.accountId,
      bucketName: config.bucketName,
      apiToken,
      endpoint: CLOUDFLARE_API,
      jurisdiction: config.jurisdiction,
    }
  }

  async injectCode(
    targetDir: string,
    secrets: CloudflareR2Secrets,
    _config: CloudflareR2AdapterConfig,
  ): Promise<void> {
    upsertEnvVars(targetDir, {
      CLOUDFLARE_ACCOUNT_ID: secrets.accountId,
      CLOUDFLARE_R2_BUCKET: secrets.bucketName,
      CLOUDFLARE_API_TOKEN: secrets.apiToken,
      CLOUDFLARE_R2_JURISDICTION: secrets.jurisdiction,
    })
    writeBoilerplate(
      targetDir,
      "lib/cloudflare-r2.ts",
      `const endpoint = "https://api.cloudflare.com/client/v4"

function objectUrl(key: string): string {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID!
  const bucket = process.env.CLOUDFLARE_R2_BUCKET!
  return endpoint + "/accounts/" + accountId + "/r2/buckets/"
    + encodeURIComponent(bucket) + "/objects/"
    + key.split("/").map(encodeURIComponent).join("/")
}

function headers(): HeadersInit {
  const jurisdiction = process.env.CLOUDFLARE_R2_JURISDICTION
  return {
    Authorization: "Bearer " + process.env.CLOUDFLARE_API_TOKEN,
    ...(jurisdiction && jurisdiction !== "default"
      ? { "cf-r2-jurisdiction": jurisdiction }
      : {}),
  }
}

export async function putR2Object(
  key: string,
  body: BodyInit,
  contentType = "application/octet-stream",
): Promise<void> {
  const response = await fetch(objectUrl(key), {
    method: "PUT",
    headers: { ...headers(), "Content-Type": contentType },
    body,
  })
  if (!response.ok) {
    throw new Error("Cloudflare R2 upload failed: HTTP " + response.status)
  }
}

export async function getR2Object(key: string): Promise<Response> {
  const response = await fetch(objectUrl(key), { headers: headers() })
  if (!response.ok) {
    throw new Error("Cloudflare R2 download failed: HTTP " + response.status)
  }
  return response
}

export async function deleteR2Object(key: string): Promise<void> {
  const response = await fetch(objectUrl(key), { method: "DELETE", headers: headers() })
  if (!response.ok) {
    throw new Error("Cloudflare R2 delete failed: HTTP " + response.status)
  }
}
`,
    )
  }

  async validate(
    secrets: CloudflareR2Secrets,
    _config: CloudflareR2AdapterConfig,
  ): Promise<ValidationResult> {
    const key = `.bootstrap-cli-validation-${Date.now()}`
    try {
      const upload = await requestObject(secrets, key, {
        method: "PUT",
        headers: { "Content-Type": "text/plain" },
        body: "bootstrap-cli validation",
      })
      if (!upload.ok) {
        return { success: false, details: `R2 validation upload HTTP ${upload.status}` }
      }
      const remove = await requestObject(secrets, key, { method: "DELETE" })
      if (!remove.ok) {
        return { success: false, details: `R2 validation cleanup HTTP ${remove.status}` }
      }
      return { success: true, details: "Cloudflare R2 accepted a validation object" }
    } catch (error) {
      return {
        success: false,
        details: error instanceof Error ? error.message : String(error),
      }
    }
  }

  async getWalkthroughData(
    secrets: CloudflareR2Secrets,
    _config: CloudflareR2AdapterConfig,
  ): Promise<WalkthroughData> {
    return {
      resourceName: secrets.bucketName,
      dashboardUrl: `https://dash.cloudflare.com/${secrets.accountId}/r2/overview`,
      liveStatus: {
        accountId: secrets.accountId,
        bucketName: secrets.bucketName,
        endpoint: secrets.endpoint,
        jurisdiction: secrets.jurisdiction,
        proof: "PUT + DELETE validation object",
      },
    }
  }
}

export const cloudflareR2Adapter = new CloudflareR2Adapter()
