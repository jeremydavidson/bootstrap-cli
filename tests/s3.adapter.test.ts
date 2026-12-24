import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it, vi } from "vitest"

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
  it("rejects incomplete static AWS credentials", async () => {
    await expect(new S3Adapter().provision({
      enabled: true,
      bucketName: "web-assets",
      region: "us-east-1",
      setupAuthMode: "accessKey",
      appAuthMode: "default",
    }, "")).rejects.toThrow("accessKey setup requires")
  })

  it("rejects app static credentials with non-static setup", async () => {
    await expect(new S3Adapter().provision({
      enabled: true,
      bucketName: "web-assets",
      region: "us-east-1",
      setupAuthMode: "default",
      appAuthMode: "accessKey",
    }, "token-placeholder")).rejects.toThrow("requires setupAuthMode")
  })

  it("builds walkthrough data", async () => {
    const walkthrough = await new S3Adapter().getWalkthroughData({
      bucketName: "web-assets",
      region: "us-east-1",
      appAuthMode: "default",
    })

    expect(walkthrough.resourceName).toBe("web-assets")
  })

  it("injects S3 environment and client configuration", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bootstrap-s3-"))
    await new S3Adapter().injectCode(dir, {
      bucketName: "web-assets",
      region: "us-east-1",
      appAuthMode: "default",
      profile: "default",
    })

    expect(readFileSync(join(dir, ".env.local"), "utf8"))
      .toContain("S3_BUCKET_NAME=web-assets")
    expect(readFileSync(join(dir, "lib/s3.ts"), "utf8"))
      .toContain("S3Client")
  })

  it("reuses a bucket with default-chain setup credentials", async () => {
    send.mockResolvedValue({})
    const secrets = await new S3Adapter().provision({
      enabled: true,
      bucketName: "web-assets",
      region: "us-east-1",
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
  })

  it("provisions static app credentials", async () => {
    send.mockClear()
    send.mockResolvedValue({})
    const secrets = await new S3Adapter().provision({
      enabled: true,
      bucketName: "web-assets",
      region: "us-east-1",
      setupAuthMode: "accessKey",
      appAuthMode: "accessKey",
      accessKeyId: "access-key-placeholder",
    }, "secret-key-placeholder")

    expect(secrets.accessKeyId).toBe("access-key-placeholder")
    expect(secrets.secretAccessKey).toBe("secret-key-placeholder")
  })
})
