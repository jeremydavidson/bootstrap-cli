import type {
  R2ServiceConfig,
  ValidationResult,
  WalkthroughData,
} from "../config/schema.js"
import { R2ServiceConfigSchema } from "../config/schema.js"
import { writeBoilerplate } from "../engine/ast.js"
import { upsertEnvVars } from "../engine/env.js"
import type { ServiceAdapter } from "./base.js"

export const R2AdapterConfigSchema = R2ServiceConfigSchema
export type R2AdapterConfig = R2ServiceConfig

export interface R2Secrets {
  accountId: string
  bucketName: string
  apiToken: string
  endpoint: string
}

const apiBase = (accountId: string) => `https://api.cloudflare.com/client/v4/accounts/${accountId}`

export class R2Adapter
implements ServiceAdapter<R2AdapterConfig, R2Secrets> {
  readonly id = "r2"
  readonly name = "Cloudflare R2"
  readonly category = "database" as const
  readonly packages = []

  async promptOptions(): Promise<R2AdapterConfig> {
    const { text } = await import("@clack/prompts")
    const accountId = await text({ message: "Cloudflare account ID" })
    const bucketName = await text({ message: "R2 bucket name" })
    if (typeof accountId !== "string" || typeof bucketName !== "string") {
      throw new Error("Cancelled")
    }
    return { enabled: true, accountId, bucketName }
  }

  async provision(config: R2AdapterConfig, masterToken: string): Promise<R2Secrets> {
    const apiToken = masterToken.trim()
    if (!apiToken) {
      throw new Error("Cloudflare API token is empty")
    }
    const endpoint = config.endpoint ?? `https://${config.accountId}.r2.cloudflarestorage.com`
    const headers = { Authorization: `Bearer ${apiToken}` }
    const list = await fetch(`${apiBase(config.accountId)}/r2/buckets`, { headers })
    if (!list.ok) {
      throw new Error(`Cloudflare R2 HTTP ${list.status}`)
    }
    const payload = await list.json() as { result?: Array<{ name?: string }> }
    if (!payload.result?.some((bucket) => bucket.name === config.bucketName)) {
      const create = await fetch(`${apiBase(config.accountId)}/r2/buckets`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ name: config.bucketName }),
      })
      if (!create.ok && create.status !== 409) {
        throw new Error(`Cloudflare R2 bucket creation HTTP ${create.status}`)
      }
    }
    return { ...config, apiToken, endpoint }
  }

  async injectCode(targetDir: string, secrets: R2Secrets): Promise<void> {
    upsertEnvVars(targetDir, {
      CLOUDFLARE_API_TOKEN: secrets.apiToken,
      CLOUDFLARE_ACCOUNT_ID: secrets.accountId,
      R2_BUCKET_NAME: secrets.bucketName,
      R2_ENDPOINT: secrets.endpoint,
    })
    writeBoilerplate(
      targetDir,
      "lib/r2.ts",
      `export const r2Config = {
  accountId: process.env.CLOUDFLARE_ACCOUNT_ID!,
  bucketName: process.env.R2_BUCKET_NAME!,
  endpoint: process.env.R2_ENDPOINT!,
}

export async function listR2Buckets(): Promise<unknown> {
  const response = await fetch(
    \`https://api.cloudflare.com/client/v4/accounts/\${r2Config.accountId}/r2/buckets\`,
    { headers: { Authorization: \`Bearer \${process.env.CLOUDFLARE_API_TOKEN!}\` } },
  )
  if (!response.ok) {
    throw new Error(\`Cloudflare R2 HTTP \${response.status}\`)
  }
  return response.json()
}
`,
    )
  }

  async validate(secrets: R2Secrets, _config: R2AdapterConfig): Promise<ValidationResult> {
    try {
      const response = await fetch(
        `${apiBase(secrets.accountId)}/r2/buckets/${encodeURIComponent(secrets.bucketName)}`,
        { headers: { Authorization: `Bearer ${secrets.apiToken}` } },
      )
      return {
        success: response.ok,
        details: response.ok ? "Verified Cloudflare R2 access" : `Cloudflare R2 HTTP ${response.status}`,
      }
    } catch (error) {
      return { success: false, details: error instanceof Error ? error.message : String(error) }
    }
  }

  async getWalkthroughData(secrets: R2Secrets): Promise<WalkthroughData> {
    return {
      resourceName: secrets.bucketName,
      dashboardUrl: `https://dash.cloudflare.com/${secrets.accountId}/r2`,
      liveStatus: { bucketName: secrets.bucketName, endpoint: secrets.endpoint },
    }
  }
}

export const r2Adapter = new R2Adapter()
