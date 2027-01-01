import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { beforeEach, describe, expect, it, vi } from "vitest"

const { send } = vi.hoisted(() => ({ send: vi.fn() }))
vi.mock("@aws-sdk/client-s3", () => ({
  S3Client: class {
    send = send
  },
  HeadBucketCommand: class {
    constructor(input: unknown) {
      Object.assign(this, input)
    }
  },
  CreateBucketCommand: class {
    constructor(input: unknown) {
      Object.assign(this, input)
    }
  },
}))

import { S3Adapter } from "../src/adapters/s3.adapter.js"

describe("S3Adapter", () => {
  beforeEach(() => {
    send.mockReset()
  })

  it("rejects incomplete static AWS credentials", async () => {
    await expect(new S3Adapter().provision({
      enabled: true,
      bucketName: "web-assets",
      region: "us-west-2",
      setupAuthMode: "accessKey",
      appAuthMode: "default",
    }, "")).rejects.toThrow("accessKey setup requires")
  })

  it("rejects app static credentials with non-static setup", async () => {
    await expect(new S3Adapter().provision({
      enabled: true,
      bucketName: "web-assets",
      region: "us-west-2",
      setupAuthMode: "default",
      appAuthMode: "accessKey",
    }, "token-placeholder")).rejects.toThrow("requires setupAuthMode")
  })

  it("builds walkthrough data", async () => {
    const walkthrough = await new S3Adapter().getWalkthroughData({
      bucketName: "web-assets",
      region: "us-west-2",
      appAuthMode: "default",
    })

    expect(walkthrough.resourceName).toBe("web-assets")
  })

  it("injects S3 environment and client configuration", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bootstrap-s3-"))
    await new S3Adapter().injectCode(dir, {
      bucketName: "web-assets",
      region: "us-west-2",
      appAuthMode: "default",
      profile: "default",
    })

    expect(readFileSync(join(dir, ".env.local"), "utf8"))
      .toContain("S3_BUCKET_NAME=web-assets")
    expect(readFileSync(join(dir, ".env.local"), "utf8"))
      .toContain("S3_APP_AUTH_MODE=default")
    expect(readFileSync(join(dir, "lib/s3.ts"), "utf8"))
      .toContain("S3Client")
  })

  it("injects static credentials and profile settings", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bootstrap-s3-static-"))
    await new S3Adapter().injectCode(dir, {
      bucketName: "web-assets",
      region: "us-west-2",
      appAuthMode: "accessKey",
      accessKeyId: "access-key-placeholder",
      secretAccessKey: "secret-key-placeholder",
    })

    const env = readFileSync(join(dir, ".env.local"), "utf8")
    expect(env).toContain("S3_APP_AUTH_MODE=accessKey")
    expect(env).toContain("AWS_ACCESS_KEY_ID=access-key-placeholder")
    expect(env).toContain("AWS_SECRET_ACCESS_KEY=secret-key-placeholder")
  })

  it("reuses a bucket with default-chain setup credentials", async () => {
    send.mockResolvedValue({})
    const secrets = await new S3Adapter().provision({
      enabled: true,
      bucketName: "web-assets",
      region: "us-west-2",
      setupAuthMode: "default",
      appAuthMode: "default",
    }, "")

    expect(secrets.bucketName).toBe("web-assets")
    expect(send).toHaveBeenCalled()
  })

  it("creates a missing bucket and validates access", async () => {
    send.mockClear()
    send
      .mockRejectedValueOnce({ $metadata: { httpStatusCode: 404 } })
      .mockResolvedValue({})
    const adapter = new S3Adapter()
    await adapter.provision({
      enabled: true,
      bucketName: "web-assets",
      region: "eu-west-1",
      setupAuthMode: "default",
      appAuthMode: "default",
    }, "")
    const result = await adapter.validate({
      bucketName: "web-assets",
      region: "eu-west-1",
      appAuthMode: "default",
    })

    expect(result.success).toBe(true)
    expect(send).toHaveBeenCalledTimes(3)
    expect(send.mock.calls[1]?.[0]).toMatchObject({
      Bucket: "web-assets",
      CreateBucketConfiguration: { LocationConstraint: "eu-west-1" },
    })
  })

  it("omits LocationConstraint when creating a us-east-1 bucket", async () => {
    send
      .mockRejectedValueOnce({ $metadata: { httpStatusCode: 404 } })
      .mockResolvedValue({})

    await new S3Adapter().provision({
      enabled: true,
      bucketName: "web-assets",
      region: "us-east-1",
      setupAuthMode: "default",
      appAuthMode: "default",
    }, "")

    expect(send.mock.calls[1]?.[0]).toEqual({ Bucket: "web-assets" })
  })

  it("sets LocationConstraint when creating a us-west-2 bucket", async () => {
    send
      .mockRejectedValueOnce({ $metadata: { httpStatusCode: 404 } })
      .mockResolvedValue({})

    await new S3Adapter().provision({
      enabled: true,
      bucketName: "web-assets",
      region: "us-west-2",
      setupAuthMode: "default",
      appAuthMode: "default",
    }, "")

    expect(send.mock.calls[1]?.[0]).toMatchObject({
      Bucket: "web-assets",
      CreateBucketConfiguration: { LocationConstraint: "us-west-2" },
    })
  })

  it("uses a named profile for provisioning and validation", async () => {
    send.mockResolvedValue({})
    const adapter = new S3Adapter()
    const secrets = await adapter.provision({
      enabled: true,
      bucketName: "web-assets",
      region: "us-west-2",
      setupAuthMode: "profile",
      appAuthMode: "default",
      profile: "developer",
    }, "")

    expect(secrets.profile).toBe("developer")
    const result = await adapter.validate(secrets)
    expect(result.success).toBe(true)
  })

  it("reports provisioning failures that are not missing buckets", async () => {
    const failure = new Error("access denied")
    send.mockRejectedValue(failure)

    await expect(new S3Adapter().provision({
      enabled: true,
      bucketName: "web-assets",
      region: "us-west-2",
      setupAuthMode: "default",
      appAuthMode: "default",
    }, "")).rejects.toThrow("access denied")
  })

  it("reports validation failures", async () => {
    send.mockRejectedValue(new Error("bucket unavailable"))

    const result = await new S3Adapter().validate({
      bucketName: "web-assets",
      region: "us-west-2",
      appAuthMode: "default",
    })

    expect(result).toEqual({ success: false, details: "bucket unavailable" })
  })

  it("provisions static app credentials", async () => {
    send.mockClear()
    send.mockResolvedValue({})
    const secrets = await new S3Adapter().provision({
      enabled: true,
      bucketName: "web-assets",
      region: "us-west-2",
      setupAuthMode: "accessKey",
      appAuthMode: "accessKey",
      accessKeyId: "access-key-placeholder",
    }, "secret-key-placeholder")

    expect(secrets.accessKeyId).toBe("access-key-placeholder")
    expect(secrets.secretAccessKey).toBe("secret-key-placeholder")
  })
})
