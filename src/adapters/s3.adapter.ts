import type { BucketLocationConstraint } from "@aws-sdk/client-s3"
import {
  CreateBucketCommand,
  HeadBucketCommand,
  S3Client,
} from "@aws-sdk/client-s3"
import { fromIni, fromNodeProviderChain } from "@aws-sdk/credential-providers"

import type {
  S3ServiceConfig,
  ValidationResult,
  WalkthroughData,
} from "../config/schema.js"
import { S3ServiceConfigSchema } from "../config/schema.js"
import { writeBoilerplate } from "../engine/ast.js"
import { upsertEnvVars } from "../engine/env.js"
import type { ServiceAdapter } from "./base.js"

export const S3AdapterConfigSchema = S3ServiceConfigSchema
export type S3AdapterConfig = S3ServiceConfig

export interface S3Secrets {
  bucketName: string
  region: string
  appAuthMode: S3AdapterConfig["appAuthMode"]
  accessKeyId?: string
  secretAccessKey?: string
  profile?: string
  setupAccessKeyId?: string
  setupSecretAccessKey?: string
  setupProfile?: string
}

function credentials(config: S3AdapterConfig, token: string) {
  if (config.setupAuthMode === "profile") {
    return fromIni({ profile: config.profile ?? "default" })
  }
  if (config.setupAuthMode === "default") {
    return fromNodeProviderChain()
  }
  if (!config.accessKeyId || !token.trim()) {
    throw new Error("S3 accessKey setup requires accessKeyId and secret access key")
  }
  return { accessKeyId: config.accessKeyId, secretAccessKey: token.trim() }
}

export class S3Adapter
implements ServiceAdapter<S3AdapterConfig, S3Secrets> {
  readonly id = "s3"
  readonly name = "Amazon S3"
  readonly category = "database" as const
  readonly packages = ["@aws-sdk/client-s3", "@aws-sdk/credential-providers"]

  async promptOptions(): Promise<S3AdapterConfig> {
    const { select, text } = await import("@clack/prompts")
    const bucketName = await text({ message: "S3 bucket name" })
    const region = await text({ message: "AWS region", initialValue: "us-east-1" })
    const setupAuthMode = await select({
      message: "AWS setup credential mode",
      options: [
        { value: "default", label: "Default credential chain" },
        { value: "profile", label: "Named profile" },
        { value: "accessKey", label: "Access key and secret" },
      ],
    })
    if (typeof bucketName !== "string" || typeof region !== "string" || typeof setupAuthMode !== "string") {
      throw new Error("Cancelled")
    }
    const profile = setupAuthMode === "profile"
      ? await text({
        message: "AWS shared profile name",
        initialValue: "default",
        validate: (value) => value.length > 0 ? undefined : "Required",
      })
      : undefined
    if (profile !== undefined && typeof profile !== "string") {
      throw new Error("Cancelled")
    }
    const accessKeyId = setupAuthMode === "accessKey"
      ? await text({
        message: "AWS access key ID",
        validate: (value) => value.length > 0 ? undefined : "Required",
      })
      : undefined
    if (accessKeyId !== undefined && typeof accessKeyId !== "string") {
      throw new Error("Cancelled")
    }
    return {
      enabled: true,
      bucketName,
      region,
      setupAuthMode: setupAuthMode as S3AdapterConfig["setupAuthMode"],
      appAuthMode: "default",
      profile,
      accessKeyId,
    }
  }

  async provision(config: S3AdapterConfig, masterToken: string): Promise<S3Secrets> {
    if (config.appAuthMode === "accessKey" && config.setupAuthMode !== "accessKey") {
      throw new Error("S3 appAuthMode accessKey requires setupAuthMode accessKey")
    }
    const client = new S3Client({
      region: config.region,
      credentials: credentials(config, masterToken),
    })
    try {
      await client.send(new HeadBucketCommand({ Bucket: config.bucketName }))
    } catch (error) {
      const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode
      if (status !== 404) {
        throw error
      }
      await client.send(new CreateBucketCommand({
        Bucket: config.bucketName,
        ...(config.region !== "us-east-1"
          ? {
            CreateBucketConfiguration: {
              LocationConstraint: config.region as BucketLocationConstraint,
            },
          }
          : {}),
      }))
    }
    return {
      bucketName: config.bucketName,
      region: config.region,
      appAuthMode: config.appAuthMode,
      accessKeyId: config.appAuthMode === "accessKey" ? config.accessKeyId : undefined,
      secretAccessKey: config.appAuthMode === "accessKey" ? masterToken : undefined,
      profile: config.appAuthMode === "default" ? config.profile : undefined,
      setupAccessKeyId: config.setupAuthMode === "accessKey" ? config.accessKeyId : undefined,
      setupSecretAccessKey: config.setupAuthMode === "accessKey" ? masterToken : undefined,
      setupProfile: config.setupAuthMode === "profile" ? config.profile : undefined,
    }
  }

  async injectCode(targetDir: string, secrets: S3Secrets): Promise<void> {
    upsertEnvVars(targetDir, {
      AWS_REGION: secrets.region,
      S3_BUCKET_NAME: secrets.bucketName,
      ...(secrets.accessKeyId ? { AWS_ACCESS_KEY_ID: secrets.accessKeyId } : {}),
      ...(secrets.secretAccessKey ? { AWS_SECRET_ACCESS_KEY: secrets.secretAccessKey } : {}),
      ...(secrets.profile ? { AWS_PROFILE: secrets.profile } : {}),
    })
    writeBoilerplate(
      targetDir,
      "lib/s3.ts",
      `import { S3Client } from "@aws-sdk/client-s3"

export const s3 = new S3Client({ region: process.env.AWS_REGION })
export const bucketName = process.env.S3_BUCKET_NAME!
`,
    )
  }

  async validate(secrets: S3Secrets): Promise<ValidationResult> {
    try {
      const client = new S3Client({
        region: secrets.region,
        credentials: secrets.setupAccessKeyId && secrets.setupSecretAccessKey
          ? {
            accessKeyId: secrets.setupAccessKeyId,
            secretAccessKey: secrets.setupSecretAccessKey,
          }
          : secrets.setupProfile
            ? fromIni({ profile: secrets.setupProfile })
            : undefined,
      })
      await client.send(new HeadBucketCommand({ Bucket: secrets.bucketName }))
      return { success: true, details: `Verified S3 bucket ${secrets.bucketName}` }
    } catch (error) {
      return { success: false, details: error instanceof Error ? error.message : String(error) }
    }
  }

  async getWalkthroughData(secrets: S3Secrets): Promise<WalkthroughData> {
    return {
      resourceName: secrets.bucketName,
      dashboardUrl: `https://${secrets.region}.console.aws.amazon.com/s3/buckets/${secrets.bucketName}`,
      liveStatus: { bucketName: secrets.bucketName, region: secrets.region },
    }
  }
}

export const s3Adapter = new S3Adapter()
