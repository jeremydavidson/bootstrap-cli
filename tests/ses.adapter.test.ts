import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

const sendMock = vi.fn()

vi.mock("@aws-sdk/client-ses", () => {
  class SESClient {
    send = sendMock
  }
  class VerifyDomainIdentityCommand {
    input: unknown
    constructor(input: unknown) {
      this.input = input
    }
  }
  class VerifyDomainDkimCommand {
    input: unknown
    constructor(input: unknown) {
      this.input = input
    }
  }
  class SendEmailCommand {
    input: unknown
    constructor(input: unknown) {
      this.input = input
    }
  }
  class GetIdentityVerificationAttributesCommand {
    input: unknown
    constructor(input: unknown) {
      this.input = input
    }
  }
  class GetIdentityDkimAttributesCommand {
    input: unknown
    constructor(input: unknown) {
      this.input = input
    }
  }
  return {
    SESClient,
    VerifyDomainIdentityCommand,
    VerifyDomainDkimCommand,
    SendEmailCommand,
    GetIdentityVerificationAttributesCommand,
    GetIdentityDkimAttributesCommand,
  }
})

vi.mock("@aws-sdk/credential-providers", () => ({
  fromEnv: () => async () => ({
    accessKeyId: "AKIATEST",
    secretAccessKey: "secret",
  }),
  fromIni: () => async () => ({
    accessKeyId: "AKIAPROFILE",
    secretAccessKey: "profile-secret",
  }),
  fromNodeProviderChain: () => async () => ({
    accessKeyId: "AKIADEFAULT",
    secretAccessKey: "default-secret",
  }),
}))

import {
  buildSesDnsRecords,
  formatSesDnsInstructions,
  isSesAuthSentinel,
  SES_TOKEN_DEFAULT,
  SES_TOKEN_PROFILE,
  SesAdapter,
} from "../src/adapters/ses.adapter.js"
import { parseBootstrapConfig } from "../src/config/schema.js"

afterEach(() => {
  sendMock.mockReset()
  vi.restoreAllMocks()
})

describe("SES config schema", () => {
  it("parses ses service settings and token", () => {
    const config = parseBootstrapConfig({
      targetDir: ".",
      services: {
        ses: {
          enabled: true,
          region: "us-west-2",
          domain: "example.com",
          setupAuthMode: "accessKey",
          appAuthMode: "accessKey",
          accessKeyId: "AKIATEST",
        },
      },
      tokens: {
        ses: "secret-access-key",
      },
    })
    expect(config.services.ses?.domain).toBe("example.com")
    expect(config.services.ses?.setupAuthMode).toBe("accessKey")
    expect(config.tokens?.ses).toBe("secret-access-key")
  })
})

describe("SES DNS helpers", () => {
  it("builds verification TXT and DKIM CNAMEs", () => {
    const records = buildSesDnsRecords("example.com", "verify-token", ["abc", "def"])
    expect(records).toEqual([
      { type: "TXT", hostName: "_amazonses", value: "verify-token" },
      {
        type: "CNAME",
        hostName: "abc._domainkey",
        value: "abc.dkim.amazonses.com",
      },
      {
        type: "CNAME",
        hostName: "def._domainkey",
        value: "def.dkim.amazonses.com",
      },
    ])
    expect(formatSesDnsInstructions("example.com", "verify-token", ["abc"], "eu-west-1"))
      .toContain("_amazonses")
  })

  it("recognizes auth sentinel tokens", () => {
    expect(isSesAuthSentinel(SES_TOKEN_DEFAULT)).toBe(true)
    expect(isSesAuthSentinel(SES_TOKEN_PROFILE)).toBe(true)
    expect(isSesAuthSentinel("wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY")).toBe(false)
  })
})

describe("SesAdapter", () => {
  it("provisions a domain identity and injects access-key env vars", async () => {
    sendMock
      .mockResolvedValueOnce({ VerificationToken: "verify-token" })
      .mockResolvedValueOnce({ DkimTokens: ["aaa", "bbb", "ccc"] })

    const adapter = new SesAdapter()
    const config = {
      enabled: true,
      mode: "create" as const,
      region: "us-east-1",
      domain: "Example.COM",
      fromEmail: "hello@example.com",
      fromName: "Bootstrap",
      setupAuthMode: "accessKey" as const,
      appAuthMode: "accessKey" as const,
      accessKeyId: "AKIATEST",
      applyDnsViaCloudflare: false,
    }

    const secrets = await adapter.provision(config, "super-secret")
    expect(secrets.domain).toBe("example.com")
    expect(secrets.verificationToken).toBe("verify-token")
    expect(secrets.dkimTokens).toEqual(["aaa", "bbb", "ccc"])
    expect(secrets.secretAccessKey).toBe("super-secret")

    const dir = mkdtempSync(join(tmpdir(), "bootstrap-ses-"))
    await adapter.injectCode(dir, secrets, config)

    const env = readFileSync(join(dir, ".env.local"), "utf8")
    expect(env).toContain("AWS_ACCESS_KEY_ID=AKIATEST")
    expect(env).toContain("AWS_SECRET_ACCESS_KEY=super-secret")
    expect(env).toContain("SES_FROM_EMAIL=hello@example.com")
    expect(env).toContain("SES_APP_AUTH_MODE=accessKey")

    const client = readFileSync(join(dir, "lib/ses.ts"), "utf8")
    expect(client).toContain("@aws-sdk/client-ses")
    expect(client).toContain("sendBootstrapEmail")
  })

  it("injects default-chain mode without writing access keys", async () => {
    sendMock
      .mockResolvedValueOnce({ VerificationToken: "verify-token" })
      .mockResolvedValueOnce({ DkimTokens: ["aaa"] })

    const adapter = new SesAdapter()
    const config = {
      enabled: true,
      mode: "existing" as const,
      region: "us-west-2",
      domain: "example.com",
      fromName: "Bootstrap",
      setupAuthMode: "default" as const,
      appAuthMode: "default" as const,
      applyDnsViaCloudflare: false,
    }

    const secrets = await adapter.provision(config, SES_TOKEN_DEFAULT)
    expect(secrets.secretAccessKey).toBeUndefined()

    const dir = mkdtempSync(join(tmpdir(), "bootstrap-ses-default-"))
    await adapter.injectCode(dir, secrets, config)
    const env = readFileSync(join(dir, ".env.local"), "utf8")
    expect(env).toContain("SES_APP_AUTH_MODE=default")
    expect(env).not.toContain("AWS_ACCESS_KEY_ID=")
    expect(env).not.toContain("AWS_SECRET_ACCESS_KEY=")
  })

  it("returns sentinel tokens from promptMasterToken", async () => {
    const adapter = new SesAdapter()
    await expect(
      adapter.promptMasterToken({
        enabled: true,
        mode: "existing",
        region: "us-east-1",
        domain: "example.com",
        fromName: "Bootstrap",
        setupAuthMode: "profile",
        appAuthMode: "default",
        profile: "dev",
        applyDnsViaCloudflare: false,
      }),
    ).resolves.toBe(SES_TOKEN_PROFILE)

    await expect(
      adapter.promptMasterToken({
        enabled: true,
        mode: "existing",
        region: "us-east-1",
        domain: "example.com",
        fromName: "Bootstrap",
        setupAuthMode: "default",
        appAuthMode: "default",
        applyDnsViaCloudflare: false,
      }),
    ).resolves.toBe(SES_TOKEN_DEFAULT)
  })

  it("skips validation send when testEmail is absent", async () => {
    const adapter = new SesAdapter()
    const result = await adapter.validate(
      {
        region: "us-east-1",
        domain: "example.com",
        fromEmail: "hello@example.com",
        verificationToken: "token",
        dkimTokens: [],
        setupAuthMode: "default",
        appAuthMode: "default",
      },
      {
        enabled: true,
        mode: "existing",
        region: "us-east-1",
        domain: "example.com",
        fromName: "Bootstrap",
        setupAuthMode: "default",
        appAuthMode: "default",
        applyDnsViaCloudflare: false,
      },
    )
    expect(result.success).toBe(true)
    expect(result.details).toMatch(/Skipped email send/i)
  })
})
