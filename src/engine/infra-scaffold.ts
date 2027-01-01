import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { DEFAULT_AWS_REGION } from "../config/aws-region.js"
import type { BootstrapConfig, InfraConfig } from "../config/schema.js"

interface InfraContext {
  project: string
  cloud: InfraConfig["cloud"]
  runtime: InfraConfig["runtime"]
  database: InfraConfig["database"]
  location: string
  envKeys: string[]
}

function projectName(targetDir: string): string {
  try {
    const packageJson = JSON.parse(readFileSync(join(targetDir, "package.json"), "utf8")) as { name?: string }
    return (packageJson.name ?? "next-app").replace(/[^a-zA-Z0-9-]/g, "-")
  } catch {
    return "next-app"
  }
}

function safeScalar(value: string, label: string): string {
  if (!/^[a-zA-Z0-9._/-]+$/.test(value)) {
    throw new Error(`Invalid infrastructure ${label}`)
  }
  return value
}

function context(targetDir: string, config: BootstrapConfig): InfraContext {
  const infra = (config.infra ?? {}) as InfraConfig
  const envExample = existsSync(join(targetDir, ".env.example"))
    ? readFileSync(join(targetDir, ".env.example"), "utf8")
    : ""
  const envKeys = [...envExample.matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map((match) => match[1] ?? "")
  return {
    project: safeScalar(projectName(targetDir), "project name"),
    cloud: infra.cloud ?? "aws",
    runtime: infra.runtime ?? "serverless",
    database: infra.database ?? "auto",
    location: safeScalar(infra.location
      ?? ({ aws: DEFAULT_AWS_REGION, gcp: "us-central1", azure: "westus2" }[infra.cloud ?? "aws"]),
    "location"),
    envKeys,
  }
}

function pulumiFiles(ctx: InfraContext): Record<string, string> {
  return {
    "Pulumi.yaml": `name: ${ctx.project}
runtime: nodejs
description: Serverless-first ${ctx.cloud} deployment scaffold
`,
    "package.json": `{"private":true,"type":"module","dependencies":{"@pulumi/pulumi":"latest"}}
`,
    "Pulumi.dev.yaml": `config:
  project: ${ctx.project}
  cloud: ${ctx.cloud}
  runtime: ${ctx.runtime}
  database: ${ctx.database}
  location: ${ctx.location}
`,
    "Pulumi.prod.yaml": `config:
  project: ${ctx.project}
  cloud: ${ctx.cloud}
  runtime: ${ctx.runtime}
  database: ${ctx.database}
  location: ${ctx.location}
`,
    "src/index.ts": `import * as pulumi from "@pulumi/pulumi"

const config = new pulumi.Config()
const project = config.require("project")
const cloud = config.require("cloud")
const runtime = config.require("runtime")

export const deployment = {
  project,
  cloud,
  runtime,
  database: config.get("database") ?? "none",
  location: config.get("location") ?? "${ctx.location}",
  wellArchitected: {
    tls: true,
    leastPrivilege: true,
    encryptedStorage: true,
    deletionProtection: pulumi.getStack() === "prod",
  },
}
`,
    "README.md": "Run pulumi preview -s dev before pulumi up -s dev.\n",
  }
}

function terraformFiles(ctx: InfraContext): Record<string, string> {
  return {
    "versions.tf": `terraform {
  required_version = ">= 1.6.0"
}

variable "project" { type = string }
variable "cloud" { type = string }
variable "runtime" { type = string }
variable "database" { type = string }
variable "location" { type = string }
`,
    "dev.tfvars": `project = "${ctx.project}"
cloud = "${ctx.cloud}"
runtime = "${ctx.runtime}"
database = "${ctx.database}"
location = "${ctx.location}"
`,
    "prod.tfvars": `project = "${ctx.project}"
cloud = "${ctx.cloud}"
runtime = "${ctx.runtime}"
database = "${ctx.database}"
location = "${ctx.location}"
`,
    "main.tf": `locals {
  name = "\${var.project}-\${var.runtime}-\${var.cloud}"
  well_architected = {
    tls = true
    least_privilege = true
    encrypted_storage = true
  }
}

output "deployment_name" { value = local.name }
`,
    "README.md": "# Infrastructure\n\nRun `terraform plan -var-file=dev.tfvars` before applying.\n",
  }
}

function cdkFiles(ctx: InfraContext): Record<string, string> {
  return {
    "cdk.json": `{
  "app": "npx ts-node bin/app.ts",
  "context": {
    "project": "${ctx.project}",
    "cloud": "${ctx.cloud}",
    "runtime": "${ctx.runtime}",
    "location": "${ctx.location}"
  }
}
`,
    "package.json": `{"private":true,"dependencies":{"aws-cdk":"latest","aws-cdk-lib":"latest","constructs":"latest","ts-node":"latest","typescript":"latest"}}
`,
    "bin/app.ts": `import { App } from "aws-cdk-lib"
import { DeploymentStack } from "../lib/deployment-stack"

const app = new App()
new DeploymentStack(app, "DeploymentStack", {
  env: { region: app.node.tryGetContext("location") },
})
`,
    "lib/deployment-stack.ts": `import { Stack, Tags, type StackProps } from "aws-cdk-lib"
import type { Construct } from "constructs"

export class DeploymentStack extends Stack {
  constructor(scope: Construct, id: string, props?: StackProps) {
    super(scope, id, props)
    Tags.of(this).add("Project", "${ctx.project}")
    Tags.of(this).add("ManagedBy", "cdk")
    Tags.of(this).add("Runtime", "${ctx.runtime}")
  }
}
`,
    "README.md": "# Infrastructure\n\nRun `cdk synth` before `cdk deploy`.\n",
  }
}

export function scaffoldInfrastructure(targetDir: string, config: BootstrapConfig): string[] {
  const infra = config.infra
  if (!infra?.enabled) {
    return []
  }
  if (infra.iac === "cdk" && infra.cloud !== "aws") {
    throw new Error("AWS CDK scaffolding is only available for AWS")
  }
  const root = join(targetDir, "infra")
  if (existsSync(root)) {
    throw new Error("Refusing to overwrite existing infrastructure directory")
  }
  const files = infra.iac === "pulumi"
    ? pulumiFiles(context(targetDir, config))
    : infra.iac === "terraform"
      ? terraformFiles(context(targetDir, config))
      : cdkFiles(context(targetDir, config))
  for (const [file, contents] of Object.entries(files)) {
    const path = join(root, file)
    mkdirSync(join(path, ".."), { recursive: true })
    writeFileSync(path, contents, "utf8")
  }
  return Object.keys(files).map((file) => join("infra", file))
}
