import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, dirname, join } from "node:path"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { detectApps, resolveAppPlan, resolvePulumiProjects } from "../src/engine/app-plan.js"
import { configurePulumiProject, type PulumiRunner, runPulumi } from "../src/engine/pulumi/configure.js"
import {
  describePulumiProject,
  inspectPulumiProject,
  type PulumiProject,
  readStackConfigKeys,
  readStackSecretKeys,
} from "../src/engine/pulumi/discover.js"
import { toConfigKey, toPulumiValues } from "../src/engine/pulumi/values.js"
import { runBootstrap } from "../src/engine/runner.js"
import { stageServices } from "../src/engine/stage.js"
import { provisioned } from "./expo-fixtures.js"

let root: string
const originalPath = process.env.PATH

function write(path: string, contents: string): void {
  const full = join(root, path)
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, contents, "utf8")
}

function read(path: string): string {
  return readFileSync(join(root, path), "utf8")
}

function project(): PulumiProject {
  write("infra/Pulumi.yaml", "name: demo\nruntime:\n  name: nodejs\n")
  write("infra/Pulumi.dev.yaml", "config:\n  demo:clerkSecretKey:\n    secure: fake\n  aws:region: us-west-2\n")
  write("infra/Pulumi.prod.yaml", "config: {}\n")
  write("infra/src/index.ts", "")
  return inspectPulumiProject(join(root, "infra"), root) as PulumiProject
}

function fakePulumi(script: string): void {
  write("bin/pulumi", `#!/bin/sh\n${script}\n`)
  chmodSync(join(root, "bin/pulumi"), 0o755)
  process.env.PATH = `${join(root, "bin")}${delimiter}${originalPath}`
}

function runner(): ReturnType<typeof vi.fn<PulumiRunner>> {
  return vi.fn<PulumiRunner>(async () => undefined)
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "bootstrap-pulumi-"))
  write("package.json", "{}")
})

afterEach(() => {
  process.env.PATH = originalPath
  rmSync(root, { recursive: true, force: true })
})

describe("Pulumi detection", () => {
  it("finds projects, their runtime, and their stacks", () => {
    project()

    const found = detectApps(root).pulumi

    expect(found.map(describePulumiProject)).toEqual(["infra: demo (nodejs; dev, prod)"])
    expect(readStackConfigKeys(found[0] as PulumiProject, "dev"))
      .toEqual(new Set(["demo:clerkSecretKey", "aws:region"]))
    expect(resolvePulumiProjects(root, ["infra"])).toHaveLength(1)
    expect(() => resolvePulumiProjects(root, ["missing"])).toThrow("Pulumi project missing")
  })

  it("reads quoted keys and inline secrets", () => {
    const target = project()
    write("infra/Pulumi.prod.yaml", "config:\n  \"demo:a\": {secure: fake}\n  demo:b: plain\n")

    expect(readStackConfigKeys(target, "prod")).toEqual(new Set(["demo:a", "demo:b"]))
    expect(readStackSecretKeys(target, "prod")).toEqual(new Set(["demo:a"]))
  })

  it("finds nested projects in a tree without JavaScript markers", () => {
    rmSync(join(root, "package.json"))
    write("deploy/aws/Pulumi.yaml", "name: py\nruntime: python\n")

    expect(detectApps(root).pulumi.map((found) => found.relativeRoot)).toEqual(["deploy/aws"])
  })

  it("keeps finding apps under a root that only has Pulumi.yaml", () => {
    rmSync(join(root, "package.json"))
    write("Pulumi.yaml", "name: top\nruntime: nodejs\n")
    write("mobile/package.json", "{\"dependencies\":{\"expo\":\"~58.0.0\"}}")
    write("mobile/app.json", "{\"expo\":{}}")

    expect(detectApps(root).expo.map((app) => app.relativeRoot)).toEqual(["mobile"])
  })

  it("configures no apps when only infrastructure was chosen", () => {
    expect(resolveAppPlan(root, { nextApps: [], expoApps: [] }))
      .toEqual({ apps: [], nextRoots: [], expoApps: [] })
  })
})

describe("Pulumi values", () => {
  it("uses the camelCase names stacks already use", () => {
    expect(toConfigKey("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY")).toBe("clerkPublishableKey")
    expect(toConfigKey("DATABASE_URL")).toBe("databaseUrl")
  })

  it("encrypts everything that is not clearly public across all services", async () => {
    const staged = await stageServices(provisioned())

    const values = toPulumiValues(staged.env)
    const plain = values.filter((value) => !value.secret).map((value) => value.key)
    const secret = values.filter((value) => value.secret).map((value) => value.key)

    expect(secret).toEqual(expect.arrayContaining([
      "clerkSecretKey", "stripeSecretKey", "databaseUrl", "tursoDatabaseUrl", "betterAuthDatabaseUrl",
      "betterAuthSecret", "supabaseServiceRoleKey", "twilioAuthToken", "resendApiKey", "brevoApiKey",
      "cloudflareApiToken", "upstashRedisRestToken", "otelExporterOtlpHeaders",
    ]))
    expect(plain).toEqual(expect.arrayContaining([
      "clerkPublishableKey", "stripePublishableKey", "sentryDsn", "posthogApiKey", "sesRegion",
      "resendDomain",
    ]))
    expect(values.map((value) => value.key)).not.toContain("awsRegion")
  })

  it("encrypts a URL that carries credentials and never stores AWS keys", () => {
    const values = toPulumiValues({
      SERVICE_URL: "https://user@example.com",
      AWS_ACCESS_KEY_ID: "fake-id",
    })

    expect(values).toEqual([
      { key: "serviceUrl", envNames: ["SERVICE_URL"], value: "https://user@example.com", secret: true },
    ])
  })
})

describe("Pulumi safety", () => {
  it("encrypts URLs that can carry a token and values that only match a public one", () => {
    const values = toPulumiValues({
      OTLP_ENDPOINT: "https://collector.example.com/v1/traces?auth=fake",
      HEARTBEAT_URL: "https://example.com/beat/fake-heartbeat-token-value",
      API_URL: "https://example.com/api/v1",
      NEXT_PUBLIC_NAME: "fake-shared",
      INTERNAL_THING: "fake-shared",
      NEXT_PUBLIC_DATABASE_URL: "fake-public",
      DATABASE_URL: "fake-private",
    })
    const secrecy = Object.fromEntries(values.map((value) => [value.key, value.secret]))

    expect(secrecy).toEqual({
      apiUrl: false,
      databaseUrl: true,
      heartbeatUrl: true,
      internalThing: true,
      name: false,
      otlpEndpoint: true,
      publicDatabaseUrl: false,
    })
  })

  it("keeps a retained encrypted key secret in the helper", async () => {
    await configurePulumiProject(
      project(),
      toPulumiValues({ NEXT_PUBLIC_CLERK_SECRET_KEY: "fake-clerk" }),
      { stacks: ["dev"], overwrite: false, run: runner() },
    )

    expect(read("infra/src/bootstrap-config.ts"))
      .toContain("[\"NEXT_PUBLIC_CLERK_SECRET_KEY\", \"clerkSecretKey\", true]")
  })

  it("touches no app when only Pulumi projects are named", () => {
    write("app/layout.tsx", "")

    expect(resolveAppPlan(root, { pulumiProjects: ["infra"] }))
      .toEqual({ apps: [], nextRoots: [], expoApps: [] })
  })

  it("rejects projects outside the target and unknown stacks before doing anything", async () => {
    project()
    write("inner/package.json", "{}")
    expect(() => resolvePulumiProjects(join(root, "inner"), ["../infra"])).toThrow("inside")

    await expect(runBootstrap({
      targetDir: root,
      services: { neon: { enabled: true, databaseName: "demo", connectionString: "postgres://user@localhost/demo" } },
      options: {
        dryRun: false,
        skipValidation: true,
        walkthrough: false,
        injectTestHarness: false,
        upgradeNext: false,
        allowUnsupportedNext: false,
        pulumiProjects: ["infra"],
        pulumiStacks: ["qa"],
      },
    })).rejects.toThrow("no stack file for qa")
  })
})

describe("Pulumi configuration", () => {
  const values = toPulumiValues({
    CLERK_SECRET_KEY: "fake-clerk",
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "fake-publishable",
  })

  it("sends values on stdin, keeps existing keys, and writes the program helper", async () => {
    const run = runner()

    await configurePulumiProject(project(), values, { stacks: ["dev"], overwrite: false, run })

    expect(run.mock.calls).toEqual([[
      ["config", "set", "demo:clerkPublishableKey", "--plaintext", "--stack", "dev", "--non-interactive"],
      join(root, "infra"),
      "fake-publishable",
    ]])
    const helper = read("infra/src/bootstrap-config.ts")
    expect(helper).toContain("[\"CLERK_SECRET_KEY\", \"clerkSecretKey\", true]")
    expect(helper).not.toContain("fake-clerk")
  })

  it("replaces existing keys on request and keeps earlier helper entries", async () => {
    const run = runner()
    const target = project()

    await configurePulumiProject(target, values, { stacks: ["dev", "prod"], overwrite: true, run })
    await configurePulumiProject(target, toPulumiValues({ RESEND_API_KEY: "fake-resend" }), {
      stacks: ["dev"],
      overwrite: false,
      run,
    })

    expect(run).toHaveBeenCalledTimes(5)
    expect(read("infra/src/bootstrap-config.ts")).toContain("CLERK_SECRET_KEY")
    expect(read("infra/src/bootstrap-config.ts")).toContain("RESEND_API_KEY")
  })

  it("rejects stacks without a stack file before writing anything", async () => {
    const run = runner()

    await expect(configurePulumiProject(project(), values, { stacks: ["qa"], overwrite: false, run }))
      .rejects.toThrow("no stack file for qa")
    expect(run).not.toHaveBeenCalled()
  })

  it("finishes the other stacks and writes the helper when one stack fails", async () => {
    const run = vi.fn<PulumiRunner>(async (args) => {
      if (args.includes("dev")) {
        throw new Error("backend refused")
      }
    })

    await expect(configurePulumiProject(project(), values, { stacks: ["dev", "prod"], overwrite: true, run }))
      .rejects.toThrow("stack dev: backend refused")

    expect(run.mock.calls.filter(([args]) => args.includes("prod"))).toHaveLength(2)
    expect(read("infra/src/bootstrap-config.ts")).toContain("CLERK_SECRET_KEY")
  })

  it("surfaces CLI failures and a missing CLI", async () => {
    fakePulumi("echo 'no access to backend' >&2; exit 1")
    await expect(runPulumi(["config"], root, "fake")).rejects.toThrow("no access to backend")

    process.env.PATH = join(root, "nowhere")
    await expect(runPulumi(["config"], root, "fake")).rejects.toThrow("Install the Pulumi CLI")
  })

  it("configures a project through the runner without scaffolding over it", async () => {
    project()
    const calls = join(root, "calls")
    fakePulumi(`printf '%s ' "$@" >> ${calls}\n/bin/cat >> ${calls}\necho >> ${calls}`)

    const result = await runBootstrap({
      targetDir: root,
      services: { neon: { enabled: true, databaseName: "demo", connectionString: "postgres://user@localhost/demo" } },
      infra: { enabled: true, iac: "pulumi", cloud: "aws", runtime: "serverless", database: "auto" },
      options: {
        dryRun: false,
        skipValidation: true,
        walkthrough: false,
        injectTestHarness: false,
        upgradeNext: false,
        allowUnsupportedNext: false,
        nextApps: [],
        expoApps: [],
        pulumiProjects: ["infra"],
      },
    })

    expect(result.failed).toEqual([])
    expect(read("calls")).toContain("demo:databaseUrl --secret --stack dev")
    expect(existsSync(join(root, "infra/index.ts"))).toBe(false)
    expect(existsSync(join(root, ".env.local"))).toBe(false)
  })
})
