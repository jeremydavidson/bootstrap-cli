import {
  CreateBucketCommand,
  HeadBucketCommand,
  S3Client,
} from "@aws-sdk/client-s3"
import {
  fromEnv,
  fromIni,
  fromNodeProviderChain,
} from "@aws-sdk/credential-providers"
import type { AwsCredentialIdentity } from "@aws-sdk/types"

import type {
  S3ServiceConfig,
  ValidationResult,
  WalkthroughData,
} from "../config/schema.js"
import { S3ServiceConfigSchema } from "../config/schema.js"
import { writeBoilerplate } from "../engine/ast.js"
import { upsertEnvVars } from "../engine/env.js"
import { logger } from "../ui/logger.js"
import type { ServiceAdapter } from "./base.js"

/** Sentinel master token when CLI setup uses a named AWS shared profile. */
export const S3_TOKEN_PROFILE = "aws-profile"

/** Sentinel master token when CLI setup uses the default AWS credential chain. */
export const S3_TOKEN_DEFAULT = "aws-default"

/** Runtime configuration schema for the Amazon S3 adapter. */
export const S3AdapterConfigSchema = S3ServiceConfigSchema

/** Runtime configuration for the Amazon S3 adapter. */
export type S3AdapterConfig = S3ServiceConfig

/** Secrets and resource ids produced by Amazon S3 provisioning. */
export interface S3Secrets {
  region: string
  bucket: string
  setupAuthMode: S3AdapterConfig["setupAuthMode"]
  appAuthMode: S3AdapterConfig["appAuthMode"]
  profile?: string
  accessKeyId?: string
  secretAccessKey?: string
  sessionToken?: string
}

/** Returns true when the master token is an S3 auth-mode sentinel. */
export function isS3AuthSentinel(token: string): boolean {
  return token === S3_TOKEN_PROFILE || token === S3_TOKEN_DEFAULT
}

/** Resolve AWS credentials for CLI S3 calls. */
export function resolveS3SetupCredentials(
  config: S3AdapterConfig,
  masterToken: string,
): AwsCredentialIdentity | ReturnType<typeof fromNodeProviderChain> {
  if (config.setupAuthMode === "accessKey" || !isS3AuthSentinel(masterToken)) {
    const accessKeyId = config.accessKeyId?.trim()
    const secretAccessKey = masterToken.trim()
    if (!accessKeyId) {
      throw new Error('S3 setupAuthMode "accessKey" requires services.s3.accessKeyId')
    }
    if (!secretAccessKey || isS3AuthSentinel(secretAccessKey)) {
      throw new Error(
        'S3 setupAuthMode "accessKey" requires tokens.s3 to be the secret access key',
      )
    }
    return {
      accessKeyId,
      secretAccessKey,
      ...(config.sessionToken ? { sessionToken: config.sessionToken } : {}),
    }
  }

  if (config.setupAuthMode === "profile" || masterToken === S3_TOKEN_PROFILE) {
    return fromIni({ profile: config.profile?.trim() || "default" })
  }
  return fromNodeProviderChain()
}

/** Creates an S3 client for CLI provisioning. */
export function createS3SetupClient(
  config: S3AdapterConfig,
  masterToken: string,
): S3Client {
  return new S3Client({
    region: config.region,
    credentials: resolveS3SetupCredentials(config, masterToken),
  })
}

/** Adapter implementation for Amazon S3 object storage. */
export class S3Adapter implements ServiceAdapter<S3AdapterConfig, S3Secrets> {
  readonly id = "s3"
  readonly name = "Amazon S3"
  readonly category = "storage" as const
  readonly packages = ["@aws-sdk/client-s3"]

  async promptOptions(): Promise<S3AdapterConfig> {
    const { select, text } = await import("@clack/prompts")
    const setupAuthMode = await select({
      message: "How should the CLI authenticate to AWS for S3 setup?",
      options: [
        { value: "default", label: "Default credential chain (env, shared files, SSO, IAM role)" },
        { value: "profile", label: "Named profile from ~/.aws/credentials or ~/.aws/config" },
        { value: "accessKey", label: "Static IAM access key id + secret access key" },
      ],
      initialValue: "default",
    })
    if (typeof setupAuthMode !== "string") throw new Error("Cancelled")

    let profile: string | undefined
    let accessKeyId: string | undefined
    let sessionToken: string | undefined
    if (setupAuthMode === "profile") {
      const result = await text({
        message: "AWS shared credentials profile name",
        initialValue: process.env.AWS_PROFILE || "default",
        validate: (value) => value.length > 0 ? undefined : "Required",
      })
      if (typeof result !== "string") throw new Error("Cancelled")
      profile = result
    } else if (setupAuthMode === "accessKey") {
      const result = await text({
        message: "AWS access key id",
        placeholder: "AKIA…",
        validate: (value) => value.length > 0 ? undefined : "Required",
      })
      if (typeof result !== "string") throw new Error("Cancelled")
      accessKeyId = result
      const session = await text({ message: "AWS session token (optional, for temporary credentials)" })
      if (typeof session === "string" && session.length > 0) sessionToken = session
    }

    const appAuthMode = await select({
      message: "How should the Next.js app authenticate to S3 at runtime?",
      options: [
        { value: "accessKey", label: "Static access keys in .env (AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY)" },
        { value: "default", label: "Default chain only (IAM role / ambient credentials; no keys written)" },
      ],
      initialValue: setupAuthMode === "accessKey" ? "accessKey" : "default",
    })
    if (typeof appAuthMode !== "string") throw new Error("Cancelled")

    const region = await text({
      message: "AWS region for S3",
      initialValue: process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || "us-east-1",
      validate: (value) => value.length > 0 ? undefined : "Required",
    })
    if (typeof region !== "string") throw new Error("Cancelled")
    const bucket = await text({
      message: "S3 bucket name",
      validate: (value) => /^[a-z0-9][a-z0-9.-]+[a-z0-9]$/.test(value) ? undefined : "Use a valid S3 bucket name",
    })
    if (typeof bucket !== "string") throw new Error("Cancelled")
    const testKey = await text({
      message: "Validation object key",
      initialValue: "bootstrap-cli-validation.txt",
    })
    if (typeof testKey !== "string") throw new Error("Cancelled")

    return {
      enabled: true,
      mode: "existing",
      region,
      bucket,
      setupAuthMode: setupAuthMode as S3AdapterConfig["setupAuthMode"],
      appAuthMode: appAuthMode as S3AdapterConfig["appAuthMode"],
      profile,
      accessKeyId,
      sessionToken,
      testKey: testKey || "bootstrap-cli-validation.txt",
    }
  }

  async promptMasterToken(config: S3AdapterConfig): Promise<string> {
    if (config.setupAuthMode === "profile") return S3_TOKEN_PROFILE
    if (config.setupAuthMode === "default") return S3_TOKEN_DEFAULT
    const { password } = await import("@clack/prompts")
    const secret = await password({
      message: "AWS secret access key",
      validate: (value) => value.length > 0 ? undefined : "Required",
    })
    if (typeof secret !== "string") throw new Error("Cancelled")
    return secret
  }

  async provision(config: S3AdapterConfig, masterToken: string): Promise<S3Secrets> {
    const client = createS3SetupClient(config, masterToken)
    const bucket = config.bucket.trim()
    if (config.mode === "create") {
      logger.info(`Creating Amazon S3 bucket "${bucket}" in ${config.region}…`)
      await client.send(new CreateBucketCommand({
        Bucket: bucket,
        ...(config.region !== "us-east-1"
          ? { CreateBucketConfiguration: { LocationConstraint: config.region as never } }
          : {}),
      }))
      logger.success(`Amazon S3 bucket created: ${bucket}`)
    } else {
      logger.info(`Using existing Amazon S3 bucket "${bucket}" in ${config.region}…`)
    }

    const secrets: S3Secrets = {
      region: config.region,
      bucket,
      setupAuthMode: config.setupAuthMode,
      appAuthMode: config.appAuthMode,
      profile: config.profile,
    }
    if (config.appAuthMode === "accessKey") {
      const resolved = await resolveStaticKeysForApp(config, masterToken)
      secrets.accessKeyId = resolved.accessKeyId
      secrets.secretAccessKey = resolved.secretAccessKey
      secrets.sessionToken = resolved.sessionToken
    }
    return secrets
  }

  async injectCode(targetDir: string, secrets: S3Secrets, config: S3AdapterConfig): Promise<void> {
    const env: Record<string, string> = {
      AWS_REGION: secrets.region,
      S3_REGION: secrets.region,
      S3_BUCKET: secrets.bucket,
      S3_APP_AUTH_MODE: secrets.appAuthMode,
      ...(config.testKey ? { S3_TEST_KEY: config.testKey } : {}),
    }
    if (secrets.appAuthMode === "accessKey") {
      if (!secrets.accessKeyId || !secrets.secretAccessKey) {
        throw new Error('S3 appAuthMode "accessKey" requires access key credentials to write into .env')
      }
      env.AWS_ACCESS_KEY_ID = secrets.accessKeyId
      env.AWS_SECRET_ACCESS_KEY = secrets.secretAccessKey
      if (secrets.sessionToken) env.AWS_SESSION_TOKEN = secrets.sessionToken
    } else if (secrets.profile) {
      env.AWS_PROFILE = secrets.profile
    }
    upsertEnvVars(targetDir, env)
    writeBoilerplate(targetDir, "lib/s3.ts", `import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3"

export const s3 = new S3Client({
  region: process.env.S3_REGION || process.env.AWS_REGION || "${secrets.region}",
})

export async function putBootstrapObject(key: string, body: string): Promise<void> {
  const bucket = process.env.S3_BUCKET
  if (!bucket) throw new Error("S3_BUCKET is not set")
  await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body }))
}
`)
  }

  async validate(secrets: S3Secrets, config: S3AdapterConfig): Promise<ValidationResult> {
    try {
      const client = new S3Client({
        region: secrets.region,
        credentials: secrets.appAuthMode === "accessKey"
          && secrets.accessKeyId && secrets.secretAccessKey
          ? {
            accessKeyId: secrets.accessKeyId,
            secretAccessKey: secrets.secretAccessKey,
            ...(secrets.sessionToken ? { sessionToken: secrets.sessionToken } : {}),
          }
          : resolveS3SetupCredentials(
            { ...config, setupAuthMode: secrets.setupAuthMode },
            secrets.secretAccessKey || (
              secrets.setupAuthMode === "profile" ? S3_TOKEN_PROFILE : S3_TOKEN_DEFAULT
            ),
          ),
      })
      await client.send(new HeadBucketCommand({ Bucket: secrets.bucket }))
      return {
        success: true,
        details: `Validated access to S3 bucket ${secrets.bucket}`,
      }
    } catch (error) {
      return {
        success: false,
        details: error instanceof Error ? error.message : String(error),
      }
    }
  }

  async getWalkthroughData(secrets: S3Secrets, config: S3AdapterConfig): Promise<WalkthroughData> {
    const result = await this.validate(secrets, config)
    return {
      resourceName: secrets.bucket,
      dashboardUrl: `https://s3.console.aws.amazon.com/s3/buckets/${encodeURIComponent(secrets.bucket)}?region=${encodeURIComponent(secrets.region)}`,
      liveStatus: {
        region: secrets.region,
        bucket: secrets.bucket,
        access: result.success ? "available" : "unavailable",
        details: result.details,
        appAuthMode: secrets.appAuthMode,
      },
    }
  }
}

async function resolveStaticKeysForApp(
  config: S3AdapterConfig,
  masterToken: string,
): Promise<{ accessKeyId: string; secretAccessKey: string; sessionToken?: string }> {
  if (config.setupAuthMode === "accessKey" && config.accessKeyId && !isS3AuthSentinel(masterToken)) {
    return {
      accessKeyId: config.accessKeyId,
      secretAccessKey: masterToken,
      sessionToken: config.sessionToken,
    }
  }
  const provider = config.setupAuthMode === "profile"
    ? fromIni({ profile: config.profile || "default" })
    : config.setupAuthMode === "default" ? fromNodeProviderChain() : fromEnv()
  try {
    const credentials = await provider()
    if (!credentials.accessKeyId || !credentials.secretAccessKey) {
      throw new Error("Resolved AWS credentials were incomplete")
    }
    return {
      accessKeyId: credentials.accessKeyId,
      secretAccessKey: credentials.secretAccessKey,
      sessionToken: credentials.sessionToken,
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(
      `S3 appAuthMode "accessKey" could not resolve static credentials from setup auth (${message}). `
      + 'Use setupAuthMode "accessKey", or switch appAuthMode to "default".',
    )
  }
}

/** Registered ServiceAdapter for Amazon S3 object storage. */
export const s3Adapter = new S3Adapter()
