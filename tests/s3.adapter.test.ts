import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

const sendMock = vi.fn()

vi.mock("@aws-sdk/client-s3", () => {
  class S3Client {
    send = sendMock
  }
  class CreateBucketCommand {
    constructor(public input: unknown) {}
  }
  class HeadBucketCommand {
    constructor(public input: unknown) {}
  }
  return { S3Client, CreateBucketCommand, HeadBucketCommand }
})

vi.mock("@aws-sdk/credential-providers", () => ({
  fromEnv: () => async () => ({ accessKeyId: "env-id", secretAccessKey: "env-secret" }),
  fromIni: () => async () => ({ accessKeyId: "profile-id", secretAccessKey: "profile-secret" }),
  fromNodeProviderChain: () => async () => ({
    accessKeyId: "default-id",
    secretAccessKey: "default-secret",
  }),
}))

import {
  isS3AuthSentinel,
  resolveS3SetupCredentials,
  S3_TOKEN_DEFAULT,
  S3_TOKEN_PROFILE,
  S3Adapter,
} from "../src/adapters/s3.adapter.js"
import { parseBootstrapConfig } from "../src/config/schema.js"

afterEach(() => {
  sendMock.mockReset()
  vi.restoreAllMocks()
})

describe("S3 config schema", () => {
  it("parses bucket settings and token", () => {
    const config = parseBootstrapConfig({
      targetDir: ".",
      services: {
        s3: {
          enabled: true,
          bucket: "example-assets",
          region: "eu-west-1",
          setupAuthMode: "accessKey",
          appAuthMode: "accessKey",
          accessKeyId: "access-id",
        },
      },
      tokens: { s3: "secret-placeholder" },
    })
    expect(config.services.s3?.bucket).toBe("example-assets")
    expect(config.tokens?.s3).toBe("secret-placeholder")
  })
})

describe("S3Adapter", () => {
  it("recognizes auth sentinels and resolves all setup modes", () => {
    expect(isS3AuthSentinel(S3_TOKEN_DEFAULT)).toBe(true)
    expect(isS3AuthSentinel(S3_TOKEN_PROFILE)).toBe(true)
    expect(isS3AuthSentinel("secret-placeholder")).toBe(false)
    expect(resolveS3SetupCredentials({
      enabled: true,
      mode: "existing",
      bucket: "example-assets",
      region: "us-east-1",
      setupAuthMode: "accessKey",
      appAuthMode: "default",
      accessKeyId: "access-id",
      testKey: "test.txt",
    }, "secret-placeholder")).toEqual({
      accessKeyId: "access-id",
      secretAccessKey: "secret-placeholder",
    })
    expect(resolveS3SetupCredentials({
      enabled: true,
      mode: "existing",
      bucket: "example-assets",
      region: "us-east-1",
      setupAuthMode: "profile",
      appAuthMode: "default",
      profile: "developer",
      testKey: "test.txt",
    }, S3_TOKEN_PROFILE)).toBeTypeOf("function")
    expect(resolveS3SetupCredentials({
      enabled: true,
      mode: "existing",
      bucket: "example-assets",
      region: "us-east-1",
      setupAuthMode: "default",
      appAuthMode: "default",
      testKey: "test.txt",
    }, S3_TOKEN_DEFAULT)).toBeTypeOf("function")
  })

  it("creates a bucket and injects static app credentials", async () => {
    sendMock.mockResolvedValueOnce({})
    const config = {
      enabled: true,
      mode: "create" as const,
      bucket: "example-assets",
      region: "eu-west-1",
      setupAuthMode: "accessKey" as const,
      appAuthMode: "accessKey" as const,
      accessKeyId: "access-id",
      testKey: "test.txt",
    }
    const secrets = await new S3Adapter().provision(config, "secret-placeholder")
    const dir = mkdtempSync(join(tmpdir(), "bootstrap-s3-"))
    await new S3Adapter().injectCode(dir, secrets, config)
    const env = readFileSync(join(dir, ".env.local"), "utf8")
    expect(env).toContain("S3_BUCKET=example-assets")
    expect(env).toContain("AWS_ACCESS_KEY_ID=access-id")
    expect(env).toContain("AWS_SECRET_ACCESS_KEY=secret-placeholder")
    expect(readFileSync(join(dir, "lib/s3.ts"), "utf8")).toContain("@aws-sdk/client-s3")
    expect(sendMock).toHaveBeenCalledOnce()
  })

  it("validates bucket access and reports AWS errors", async () => {
    const adapter = new S3Adapter()
    const config = {
      enabled: true,
      mode: "existing" as const,
      bucket: "example-assets",
      region: "us-east-1",
      setupAuthMode: "default" as const,
      appAuthMode: "default" as const,
      testKey: "test.txt",
    }
    const secrets = {
      region: "us-east-1",
      bucket: "example-assets",
      setupAuthMode: "default" as const,
      appAuthMode: "default" as const,
    }
    sendMock.mockResolvedValueOnce({})
    await expect(adapter.validate(secrets, config)).resolves.toEqual({
      success: true,
      details: "Validated access to S3 bucket example-assets",
    })
    sendMock.mockRejectedValueOnce(new Error("Access denied"))
    await expect(adapter.validate(secrets, config)).resolves.toEqual({
      success: false,
      details: "Access denied",
    })
  })
})
