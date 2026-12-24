import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import {
  buildInstrumentationSource,
  buildStartupChecksSource,
  buildStartupPlatformsSource,
  injectStartupChecks,
  mergeStartupPlatforms,
  obfuscateSecret,
  parseStartupPlatformsSource,
  resolveStartupPathLayout,
} from "./startup-checks.js"

describe("startup checks helpers", () => {
  it("obfuscates secrets while keeping a recognizable prefix and suffix", () => {
    expect(obfuscateSecret("")).toBe("(empty)")
    expect(obfuscateSecret("short")).toBe("••••")
    expect(obfuscateSecret("xkeysib-abcdefghijklmnopqrstuvwxyz")).toBe("xkey…wxyz")
  })

  it("merges platform ids in a stable order without duplicates", () => {
    expect(mergeStartupPlatforms(["posthog", "unknown"], ["sentry", "posthog"])).toEqual([
      "sentry",
      "posthog",
    ])
  })

  it("parses platform ids from a generated registry file", () => {
    const source = buildStartupPlatformsSource(["brevo", "sentry"])
    expect(parseStartupPlatformsSource(source)).toEqual(["sentry", "brevo"])
    expect(source).toContain("\"sentry\"")
    expect(source).toContain("\"brevo\"")
  })

  it("emits a startup checker with env obfuscation and platform probes", () => {
    const source = buildStartupChecksSource()
    expect(source).toContain("runStartupChecks")
    expect(source).toContain("SKIP_STARTUP_CHECKS")
    expect(source).toContain("obfuscateSecret")
    expect(source).toContain("api.brevo.com/v3/account")
    expect(source).toContain("us.i.posthog.com")
    expect(source).toContain("v2/pipeline")
    expect(source).toContain("otlpSignalUrl")
    expect(source).toContain("\"traces\"")
    expect(source).toContain("\"logs\"")
    expect(source).toContain("\"metrics\"")
    expect(source).toContain("GRAFANA_OTLP_ENDPOINT")
    expect(source).toContain("NEW_RELIC_OTLP_ENDPOINT")
    expect(source).toContain("api.stripe.com/v1/account")
    expect(source).toContain("🚀")
    expect(source).toContain("🔐")
  })

  it("emits an instrumentation hook that loads Sentry then startup checks", () => {
    const layout = {
      libDir: "lib",
      instrumentationFile: "instrumentation.ts",
      checksModule: "./lib/startup-checks",
      otelModule: "./lib/otel",
      sentryServerModule: "./sentry.server.config",
      sentryEdgeModule: "./sentry.edge.config",
    }
    const withSentry = buildInstrumentationSource(layout, true)
    expect(withSentry).toContain("@sentry/nextjs")
    expect(withSentry).toContain("./sentry.server.config")
    expect(withSentry).toContain("./lib/startup-checks")
    expect(withSentry).toContain("onRequestError")
    expect(withSentry).not.toContain("registerOTelFromEnv")

    const withoutSentry = buildInstrumentationSource(layout, false)
    expect(withoutSentry).not.toContain("@sentry/nextjs")
    expect(withoutSentry).toContain("runStartupChecks")

    const withOtel = buildInstrumentationSource(layout, true, true)
    expect(withOtel).toContain("registerOTelFromEnv")
    expect(withOtel).toContain("./lib/otel")
    expect(withOtel).toContain("@sentry/nextjs")
  })
})

describe("injectStartupChecks", () => {
  it("writes lib modules and instrumentation.ts for an app/ layout", async () => {
    const dir = mkdtempSync(join(tmpdir(), "startup-app-"))
    mkdirSync(join(dir, "app"), { recursive: true })
    await injectStartupChecks(dir, ["sentry", "brevo", "stripe"])

    const platforms = readFileSync(join(dir, "lib/startup-platforms.ts"), "utf8")
    const checks = readFileSync(join(dir, "lib/startup-checks.ts"), "utf8")
    const instrumentation = readFileSync(join(dir, "instrumentation.ts"), "utf8")

    expect(platforms).toContain("\"sentry\"")
    expect(platforms).toContain("\"brevo\"")
    expect(platforms).toContain("\"stripe\"")
    expect(checks).toContain("export async function runStartupChecks")
    expect(instrumentation).toContain("./lib/startup-checks")
    expect(instrumentation).toContain("@sentry/nextjs")
    expect(resolveStartupPathLayout(dir).instrumentationFile).toBe("instrumentation.ts")
  })

  it("uses src/instrumentation.ts when the app lives under src/app", async () => {
    const dir = mkdtempSync(join(tmpdir(), "startup-src-"))
    mkdirSync(join(dir, "src/app"), { recursive: true })
    await injectStartupChecks(dir, ["posthog"])

    expect(readFileSync(join(dir, "src/instrumentation.ts"), "utf8")).toContain(
      "./lib/startup-checks",
    )
    expect(readFileSync(join(dir, "src/lib/startup-platforms.ts"), "utf8")).toContain("\"posthog\"")
  })

  it("keeps previously injected platforms when a later run adds another", async () => {
    const dir = mkdtempSync(join(tmpdir(), "startup-merge-"))
    mkdirSync(join(dir, "app"), { recursive: true })
    await injectStartupChecks(dir, ["sentry"])
    await injectStartupChecks(dir, ["posthog"])
    const platforms = readFileSync(join(dir, "lib/startup-platforms.ts"), "utf8")
    expect(parseStartupPlatformsSource(platforms)).toEqual(["sentry", "posthog"])
  })

  it("patches an existing register() hook instead of replacing it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "startup-patch-"))
    mkdirSync(join(dir, "app"), { recursive: true })
    writeFileSync(
      join(dir, "instrumentation.ts"),
      `export async function register(): Promise<void> {
  console.log("existing hook")
}
`,
      "utf8",
    )
    await injectStartupChecks(dir, ["turso"])
    const text = readFileSync(join(dir, "instrumentation.ts"), "utf8")
    expect(text).toContain("existing hook")
    expect(text).toContain("runStartupChecks")
    expect(text).toContain("./lib/startup-checks")
  })

  it("registers OpenTelemetry on Node.js when Grafana is selected", async () => {
    const dir = mkdtempSync(join(tmpdir(), "startup-otel-"))
    mkdirSync(join(dir, "app"), { recursive: true })
    await injectStartupChecks(dir, ["grafana", "newrelic"])
    const instrumentation = readFileSync(join(dir, "instrumentation.ts"), "utf8")
    expect(instrumentation).toContain("registerOTelFromEnv")
    expect(instrumentation).toContain("./lib/otel")
    expect(parseStartupPlatformsSource(
      readFileSync(join(dir, "lib/startup-platforms.ts"), "utf8"),
    )).toEqual(["grafana", "newrelic"])
  })

  it("patches OpenTelemetry into an existing startup hook", async () => {
    const dir = mkdtempSync(join(tmpdir(), "startup-otel-patch-"))
    mkdirSync(join(dir, "app"), { recursive: true })
    writeFileSync(
      join(dir, "instrumentation.ts"),
      `export async function register(): Promise<void> {
  const { runStartupChecks } = await import("./lib/startup-checks")
  await runStartupChecks()
}
`,
      "utf8",
    )
    await injectStartupChecks(dir, ["grafana"])
    const text = readFileSync(join(dir, "instrumentation.ts"), "utf8")
    expect(text).toContain("runStartupChecks")
    expect(text).toContain("registerOTelFromEnv")
  })

  it("does not write files when no platforms were requested", async () => {
    const dir = mkdtempSync(join(tmpdir(), "startup-empty-"))
    await injectStartupChecks(dir, [])
    expect(() => readFileSync(join(dir, "instrumentation.ts"), "utf8")).toThrow()
  })
})
