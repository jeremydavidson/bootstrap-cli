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
    accessKeyId: "access-key-env",
    secretAccessKey: "secret-placeholder",
  }),
  fromIni: () => async () => ({
    accessKeyId: "access-key-profile",
    secretAccessKey: "secret-profile-placeholder",
  }),
  fromNodeProviderChain: () => async () => ({
    accessKeyId: "access-key-default",
    secretAccessKey: "secret-default-placeholder",
  }),
}))

import {
  buildSesDnsRecords,
  formatSesDnsInstructions,
  isSesAuthSentinel,
  resolveSesSetupCredentials,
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
    expect(config.services.ses?.region).toBe("us-west-2")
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
      region: "us-west-2",
      domain: "Example.COM",
      fromEmail: "hello@example.com",
      fromName: "Bootstrap",
      setupAuthMode: "accessKey" as const,
      appAuthMode: "accessKey" as const,
      accessKeyId: "access-key-test",
      applyDnsViaCloudflare: false,
    }

    const secrets = await adapter.provision(config, "secret-placeholder")
    expect(secrets.domain).toBe("example.com")
    expect(secrets.verificationToken).toBe("verify-token")
    expect(secrets.dkimTokens).toEqual(["aaa", "bbb", "ccc"])
    expect(secrets.secretAccessKey).toBe("secret-placeholder")

    const dir = mkdtempSync(join(tmpdir(), "bootstrap-ses-"))
    await adapter.injectCode(dir, secrets, config)

    const env = readFileSync(join(dir, ".env.local"), "utf8")
    expect(env).toContain("AWS_ACCESS_KEY_ID=access-key-test")
    expect(env).toContain("AWS_SECRET_ACCESS_KEY=secret-placeholder")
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

  it("injects a named profile without writing static credentials", async () => {
    sendMock
      .mockResolvedValueOnce({ VerificationToken: "verify-token" })
      .mockResolvedValueOnce({ DkimTokens: [] })

    const adapter = new SesAdapter()
    const config = {
      enabled: true,
      mode: "existing" as const,
      region: "us-west-2",
      domain: "example.com",
      fromName: "Bootstrap",
      setupAuthMode: "profile" as const,
      appAuthMode: "default" as const,
      profile: "developer",
      applyDnsViaCloudflare: false,
    }

    const secrets = await adapter.provision(config, SES_TOKEN_PROFILE)
    const dir = mkdtempSync(join(tmpdir(), "bootstrap-ses-profile-"))
    await adapter.injectCode(dir, secrets, config)

    const env = readFileSync(join(dir, ".env.local"), "utf8")
    expect(env).toContain("AWS_PROFILE=developer")
    expect(env).toContain("SES_SETUP_AUTH_MODE=profile")
  })

  it("resolves access-key, profile, and default credential modes", async () => {
    expect(resolveSesSetupCredentials({
      enabled: true,
      mode: "existing",
      region: "us-west-2",
      domain: "example.com",
      fromName: "Bootstrap",
      setupAuthMode: "accessKey",
      appAuthMode: "default",
      accessKeyId: "access-key-placeholder",
      sessionToken: "session-placeholder",
      applyDnsViaCloudflare: false,
    }, "secret-placeholder")).toEqual({
      accessKeyId: "access-key-placeholder",
      secretAccessKey: "secret-placeholder",
      sessionToken: "session-placeholder",
    })

    expect(resolveSesSetupCredentials({
      enabled: true,
      mode: "existing",
      region: "us-west-2",
      domain: "example.com",
      fromName: "Bootstrap",
      setupAuthMode: "profile",
      appAuthMode: "default",
      profile: "developer",
      applyDnsViaCloudflare: false,
    }, SES_TOKEN_PROFILE)).toBeTypeOf("function")

    expect(resolveSesSetupCredentials({
      enabled: true,
      mode: "existing",
      region: "us-west-2",
      domain: "example.com",
      fromName: "Bootstrap",
      setupAuthMode: "default",
      appAuthMode: "default",
      applyDnsViaCloudflare: false,
    }, SES_TOKEN_DEFAULT)).toBeTypeOf("function")
  })

  it("rejects invalid access-key credentials", () => {
    expect(() => resolveSesSetupCredentials({
      enabled: true,
      mode: "existing",
      region: "us-west-2",
      domain: "example.com",
      fromName: "Bootstrap",
      setupAuthMode: "accessKey",
      appAuthMode: "default",
      applyDnsViaCloudflare: false,
    }, "secret-placeholder")).toThrow(/accessKeyId/)

    expect(() => resolveSesSetupCredentials({
      enabled: true,
      mode: "existing",
      region: "us-west-2",
      domain: "example.com",
      fromName: "Bootstrap",
      setupAuthMode: "accessKey",
      appAuthMode: "default",
      accessKeyId: "access-key-placeholder",
      applyDnsViaCloudflare: false,
    }, SES_TOKEN_DEFAULT)).toThrow(/secret access key/)
  })

  it("resolves static app credentials from the configured setup provider", async () => {
    sendMock
      .mockResolvedValueOnce({ VerificationToken: "verify-token" })
      .mockResolvedValueOnce({ DkimTokens: [] })

    const config = {
      enabled: true,
      mode: "create" as const,
      region: "us-west-2",
      domain: "example.com",
      fromName: "Bootstrap",
      setupAuthMode: "default" as const,
      appAuthMode: "accessKey" as const,
      applyDnsViaCloudflare: false,
    }
    const secrets = await new SesAdapter().provision(config, SES_TOKEN_DEFAULT)

    expect(secrets.accessKeyId).toBe("access-key-default")
    expect(secrets.secretAccessKey).toBe("secret-default-placeholder")
  })

  it("validates sent emails and reports send failures", async () => {
    const adapter = new SesAdapter()
    const config = {
      enabled: true,
      mode: "existing" as const,
      region: "us-west-2",
      domain: "example.com",
      fromName: "Bootstrap",
      testEmail: "you@example.com",
      setupAuthMode: "default" as const,
      appAuthMode: "default" as const,
      applyDnsViaCloudflare: false,
    }
    const secrets = {
      region: "us-west-2",
      domain: "example.com",
      fromEmail: "hello@example.com",
      verificationToken: "verify-token",
      dkimTokens: [],
      setupAuthMode: "default" as const,
      appAuthMode: "default" as const,
    }

    sendMock.mockResolvedValueOnce({ MessageId: "message-placeholder" })
    await expect(adapter.validate(secrets, config)).resolves.toEqual({
      success: true,
      details: "Sent test email message-placeholder to you@example.com",
    })

    sendMock.mockResolvedValueOnce({})
    await expect(adapter.validate(secrets, config)).resolves.toEqual({
      success: true,
      details: "Sent test email (no message id) to you@example.com",
    })

    sendMock.mockRejectedValueOnce(new Error("SES unavailable"))
    await expect(adapter.validate(secrets, config)).resolves.toEqual({
      success: false,
      details: "SES unavailable",
    })
  })

  it("loads SES verification status for the walkthrough", async () => {
    sendMock
      .mockResolvedValueOnce({
        VerificationAttributes: {
          "example.com": { VerificationStatus: "Success" },
        },
      })
      .mockResolvedValueOnce({
        DkimAttributes: {
          "example.com": { DkimVerificationStatus: "Success" },
        },
      })

    const data = await new SesAdapter().getWalkthroughData({
      region: "us-west-2",
      domain: "example.com",
      fromEmail: "hello@example.com",
      verificationToken: "verify-token",
      dkimTokens: [],
      setupAuthMode: "default",
      appAuthMode: "default",
    }, {
      enabled: true,
      mode: "existing",
      region: "us-west-2",
      domain: "example.com",
      fromName: "Bootstrap",
      setupAuthMode: "default",
      appAuthMode: "default",
      applyDnsViaCloudflare: false,
    })

    expect(data.liveStatus).toMatchObject({
      verificationStatus: "Success",
      dkimStatus: "Success",
    })

    sendMock.mockResolvedValueOnce({}).mockResolvedValueOnce({})
    const unknownData = await new SesAdapter().getWalkthroughData({
      region: "us-west-2",
      domain: "example.com",
      fromEmail: "hello@example.com",
      verificationToken: "verify-token",
      dkimTokens: [],
      setupAuthMode: "default",
      appAuthMode: "default",
    }, {
      enabled: true,
      mode: "existing",
      region: "us-west-2",
      domain: "example.com",
      fromName: "Bootstrap",
      setupAuthMode: "default",
      appAuthMode: "default",
      applyDnsViaCloudflare: false,
    })

    expect(unknownData.liveStatus).toMatchObject({
      verificationStatus: "Unknown",
      dkimStatus: "Unknown",
    })
  })

  it("returns sentinel tokens from promptMasterToken", async () => {
    const adapter = new SesAdapter()
    await expect(
      adapter.promptMasterToken({
        enabled: true,
        mode: "existing",
        region: "us-west-2",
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
        region: "us-west-2",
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
        region: "us-west-2",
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
        region: "us-west-2",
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

  it("rejects provisioning when SES omits the verification token", async () => {
    sendMock.mockResolvedValueOnce({})

    await expect(new SesAdapter().provision({
      enabled: true,
      mode: "create",
      region: "us-west-2",
      domain: "example.com",
      fromName: "Bootstrap",
      setupAuthMode: "default",
      appAuthMode: "default",
      applyDnsViaCloudflare: false,
    }, SES_TOKEN_DEFAULT)).rejects.toThrow(/verification token/)
  })

  it("rejects access-key injection when credentials are incomplete", async () => {
    await expect(new SesAdapter().injectCode(
      mkdtempSync(join(tmpdir(), "bootstrap-ses-invalid-")),
      {
        region: "us-west-2",
        domain: "example.com",
        fromEmail: "hello@example.com",
        verificationToken: "verify-token",
        dkimTokens: [],
        setupAuthMode: "default",
        appAuthMode: "accessKey",
      },
      {
        enabled: true,
        mode: "existing",
        region: "us-west-2",
        domain: "example.com",
        fromName: "Bootstrap",
        setupAuthMode: "default",
        appAuthMode: "accessKey",
        applyDnsViaCloudflare: false,
      },
    )).rejects.toThrow(/requires access key credentials/)
  })
})
