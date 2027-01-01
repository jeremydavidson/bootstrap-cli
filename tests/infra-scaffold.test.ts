import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import type { BootstrapConfig } from "../src/config/schema.js"
import { scaffoldInfrastructure } from "../src/engine/infra-scaffold.js"

const config = (iac: "pulumi" | "terraform" | "cdk"): BootstrapConfig => ({
  targetDir: ".",
  services: {},
  infra: { enabled: true, iac, cloud: "aws" as const, runtime: "serverless" as const, database: "auto" as const },
  options: {
    dryRun: false,
    skipValidation: false,
    walkthrough: false,
    injectTestHarness: false,
    upgradeNext: false,
    allowUnsupportedNext: false,
  },
})

describe("scaffoldInfrastructure", () => {
  it("writes Pulumi dev and prod defaults without env values", () => {
    const dir = mkdtempSync(join(tmpdir(), "bootstrap-infra-"))
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "example-app" }))

    const files = scaffoldInfrastructure(dir, config("pulumi"))

    expect(files).toContain("infra/Pulumi.dev.yaml")
    expect(readFileSync(join(dir, "infra/Pulumi.dev.yaml"), "utf8")).toContain("location: us-west-2")
    expect(readFileSync(join(dir, "infra/src/index.ts"), "utf8")).toContain("leastPrivilege")
  })

  it("writes Terraform stack defaults", () => {
    const dir = mkdtempSync(join(tmpdir(), "bootstrap-infra-"))
    scaffoldInfrastructure(dir, config("terraform"))

    expect(existsSync(join(dir, "infra/main.tf"))).toBe(true)
    expect(readFileSync(join(dir, "infra/prod.tfvars"), "utf8")).toContain("runtime")
  })

  it("writes AWS CDK stack defaults", () => {
    const dir = mkdtempSync(join(tmpdir(), "bootstrap-infra-"))
    scaffoldInfrastructure(dir, config("cdk"))

    expect(existsSync(join(dir, "infra/cdk.json"))).toBe(true)
    expect(readFileSync(join(dir, "infra/lib/deployment-stack.ts"), "utf8")).toContain("ManagedBy")
  })

  it("rejects CDK outside AWS and refuses overwrite", () => {
    const dir = mkdtempSync(join(tmpdir(), "bootstrap-infra-"))
    expect(() => scaffoldInfrastructure(dir, {
      ...config("cdk"),
      infra: { ...config("cdk").infra, cloud: "gcp" },
    } as BootstrapConfig)).toThrow("only available for AWS")
    scaffoldInfrastructure(dir, config("pulumi"))
    expect(() => scaffoldInfrastructure(dir, config("pulumi"))).toThrow("Refusing to overwrite")
  })
})
