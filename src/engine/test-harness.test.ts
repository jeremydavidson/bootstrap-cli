import { mkdirSync, mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import {
  buildAllTestHarnessSources,
  HARNESS_FORBIDDEN_IMPORT_RE,
  HARNESS_PLATFORM_IDS,
  harnessRelativePaths,
  injectTestHarness,
  resolveHarnessAppDir,
} from "./test-harness.js"
import {
  buildTestHarnessApiSource,
  buildTestHarnessIndexSource,
  buildTestHarnessLayoutSource,
  buildTestHarnessPlatformPageSource,
} from "./test-harness-sources.js"

describe("test harness sources", () => {
  it("covers every supported platform without vendor SDK imports", () => {
    const combined = buildAllTestHarnessSources()
    for (const id of HARNESS_PLATFORM_IDS) {
      expect(combined).toContain(id)
    }
    expect(combined).toContain("api.resend.com/emails")
    expect(combined).toContain("api.brevo.com/v3/smtp/email")
    expect(combined).toContain("email.")
    expect(combined).toContain("amazonaws.com")
    expect(combined).toContain("handleSes")
    expect(combined).toContain("api.twilio.com/2010-04-01")
    expect(combined).toContain("api.telnyx.com/v2/messages")
    expect(combined).toContain("v2/pipeline")
    expect(combined).toContain("x-sentry-envelope")
    expect(combined).toContain("/i/v0/e/")
    expect(combined).toContain("otlpSignalUrl")
    expect(combined).toContain("send-log")
    expect(combined).toContain("send-metric")
    expect(combined).toContain("GRAFANA_OTLP_ENDPOINT")
    expect(combined).toContain("NEW_RELIC_OTLP_ENDPOINT")
    expect(combined).not.toMatch(HARNESS_FORBIDDEN_IMPORT_RE)
    expect(buildTestHarnessLayoutSource()).toContain("next/link")
    expect(buildTestHarnessIndexSource()).toContain("/platform-lab/")
    expect(buildTestHarnessPlatformPageSource()).toContain("Synthetic Sentry")
    expect(buildTestHarnessApiSource()).toContain("force-dynamic")
  })
})

describe("injectTestHarness", () => {
  it("writes app/platform-lab files for an app/ layout", async () => {
    const dir = mkdtempSync(join(tmpdir(), "harness-app-"))
    mkdirSync(join(dir, "app"), { recursive: true })
    await injectTestHarness(dir)

    expect(resolveHarnessAppDir(dir)).toBe("app")
    for (const relative of harnessRelativePaths("app")) {
      const source = readFileSync(join(dir, relative), "utf8")
      expect(source.length).toBeGreaterThan(20)
      expect(source).not.toMatch(HARNESS_FORBIDDEN_IMPORT_RE)
    }
  })

  it("writes src/app files when the app lives under src/app", async () => {
    const dir = mkdtempSync(join(tmpdir(), "harness-src-"))
    mkdirSync(join(dir, "src/app"), { recursive: true })
    await injectTestHarness(dir)

    expect(resolveHarnessAppDir(dir)).toBe("src/app")
    const page = readFileSync(
      join(dir, "src/app/platform-lab/[platform]/page.tsx"),
      "utf8",
    )
    expect(page).toContain("turso")
    expect(page).toContain("resend")
    expect(page).toContain("ses")
    expect(page).toContain("twilio")
    expect(page).toContain("telnyx")
    expect(page).toContain("grafana")
    expect(page).toContain("newrelic")
    expect(
      readFileSync(join(dir, "src/app/api/platform-lab/route.ts"), "utf8"),
    ).toContain("api.resend.com")
    expect(
      readFileSync(join(dir, "src/app/api/platform-lab/route.ts"), "utf8"),
    ).toContain("api.twilio.com")
    expect(
      readFileSync(join(dir, "src/app/api/platform-lab/route.ts"), "utf8"),
    ).toContain("api.telnyx.com")
  })

  it("prefers root app/ when src/app also exists", () => {
    const dir = mkdtempSync(join(tmpdir(), "harness-both-"))
    mkdirSync(join(dir, "app"), { recursive: true })
    mkdirSync(join(dir, "src/app"), { recursive: true })
    expect(resolveHarnessAppDir(dir)).toBe("app")
  })

  it("overwrites a previous harness inject", async () => {
    const dir = mkdtempSync(join(tmpdir(), "harness-over-"))
    mkdirSync(join(dir, "app"), { recursive: true })
    await injectTestHarness(dir)
    await injectTestHarness(dir)
    expect(
      readFileSync(join(dir, "app/platform-lab/page.tsx"), "utf8"),
    ).toContain("Prove each platform")
  })
})
