import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { parse } from "dotenv"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { ServiceIdSchema } from "../src/config/schema.js"
import { detectApps, resolveAppPlan } from "../src/engine/app-plan.js"
import { resolveEnvHome, writeEnvFiles } from "../src/engine/env-targets.js"
import { describeExpoApp, inspectExpoApp } from "../src/engine/expo/discover.js"
import { wrapDefaultExport } from "../src/engine/expo/entry.js"
import { type ExpoInjectOptions, injectExpoApp, toExpoEnv } from "../src/engine/expo/inject.js"
import { runBootstrap } from "../src/engine/runner.js"
import { provisioned } from "./expo-fixtures.js"

let root: string

function write(path: string, contents: string | object): void {
  const full = join(root, path)
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, typeof contents === "string" ? contents : JSON.stringify(contents), "utf8")
}

function read(path: string): string {
  return readFileSync(join(root, path), "utf8")
}

function expoApp(dir: string, extra: Record<string, string> = {}): void {
  write(join(dir, "package.json"), {
    name: "mobile",
    main: "expo-router/entry",
    dependencies: { expo: "~58.0.0", "expo-router": "~58.0.0", ...extra },
  })
  write(join(dir, "app.json"), { expo: { name: "demo", plugins: ["expo-router"] } })
  write(join(dir, "app/_layout.tsx"), `import { Stack } from "expo-router"

export default function RootLayout() {
  return <Stack />
}
`)
}

function options(overrides: Partial<ExpoInjectOptions> = {}): ExpoInjectOptions {
  return {
    scanRoot: root,
    testHarness: true,
    run: vi.fn(async () => undefined),
    install: vi.fn(async () => "yarn" as const),
    ...overrides,
  }
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "bootstrap-expo-"))
  write("package.json", { name: "workspace", private: true })
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe("app detection", () => {
  it("finds Expo, React Native, and Next.js apps and ignores libraries", () => {
    expoApp("apps/mobile")
    write("apps/bare/package.json", { dependencies: { "react-native": "0.88.1" } })
    write("apps/bare/App.tsx", "export default function App() { return null }\n")
    write("apps/web/package.json", { dependencies: { next: "16.0.0", "react-native": "0.88.1" } })
    write("apps/web/next.config.ts", "export default {}\n")
    write("apps/web/app/layout.tsx", "")
    write("packages/ui/package.json", { dependencies: { "react-native": "0.88.1" } })

    const found = detectApps(root)

    expect(found.next.map((app) => app.relativeRoot)).toEqual(["apps/web"])
    expect(found.expo.map((app) => app.relativeRoot)).toEqual(["apps/bare", "apps/mobile"])
    expect(found.expo.map(describeExpoApp)).toEqual([
      "apps/bare: React Native 0.88.1",
      "apps/mobile: Expo ~58.0.0, Expo Router app",
    ])
  })

  it("requires explicit paths when several apps are found", () => {
    expoApp("apps/mobile")
    write("apps/web/package.json", { dependencies: { next: "16.0.0" } })
    write("apps/web/next.config.ts", "export default {}\n")

    expect(() => resolveAppPlan(root, {})).toThrow("--expo-app")
    const plan = resolveAppPlan(root, { expoApps: ["apps/mobile"] })
    expect(plan.nextRoots).toEqual([])
    expect(plan.expoApps.map((app) => app.relativeRoot)).toEqual(["apps/mobile"])
    expect(() => resolveAppPlan(root, { expoApps: ["apps/nope"] })).toThrow("Could not find Expo app")
  })

  it("selects a lone Expo app without flags", () => {
    expoApp("apps/mobile")

    expect(resolveAppPlan(root, {}).expoApps).toHaveLength(1)
  })

  it("accepts an explicit app that the scan missed", () => {
    expoApp("apps/mobile")
    write("vendor/dist/app/package.json", { dependencies: { expo: "~58.0.0" } })

    expect(resolveAppPlan(root, { expoApps: ["vendor/dist/app"] }).expoApps).toHaveLength(1)
    expect(() => resolveAppPlan(root, { expoApps: ["vendor"] })).toThrow("Could not find Expo app")
  })

  it("accepts a chosen folder when nothing is detected", () => {
    write("somewhere/package.json", {})

    expect(resolveAppPlan(root, { expoApps: ["somewhere"] }).expoApps[0]?.framework).toBe("expo")
    expect(resolveAppPlan(root, { nextApps: ["somewhere"] }).nextRoots).toEqual([join(root, "somewhere")])
  })
})

describe("env files", () => {
  it("uses the workspace root when it holds the Expo variables", () => {
    expoApp("apps/mobile")
    write(".env", "EXPO_PUBLIC_API_URL=https://api.example.com\n")

    expect(resolveEnvHome(join(root, "apps/mobile"), root)).toBe(root)
  })

  it("updates both env files and lists keys in the example without values", () => {
    write(".env", "KEEP=1\n")
    write(".env.local", "")
    write(".env.example", "KEEP=\n")

    writeEnvFiles(root, { TOKEN: "fake-token" })

    expect(parse(read(".env"))).toEqual({ KEEP: "1", TOKEN: "fake-token" })
    expect(parse(read(".env.local"))).toEqual({ TOKEN: "fake-token" })
    expect(parse(read(".env.example"))).toEqual({ KEEP: "", TOKEN: "" })
  })

  it("never writes values to a tracked env file and ignores the new one", () => {
    write(".env", "KEEP=1\n")
    spawnSync("git", ["init", "-q"], { cwd: root })
    spawnSync("git", ["add", ".env"], { cwd: root })

    writeEnvFiles(root, { TOKEN: "fake-token" })

    expect(read(".env")).toBe("KEEP=1\n")
    expect(parse(read(".env.local"))).toEqual({ TOKEN: "fake-token" })
    expect(read(".gitignore")).toContain(".env.local")
  })

  it("adds an ignore rule before the folder is a git repository", () => {
    writeEnvFiles(root, { TOKEN: "fake-token" })
    writeEnvFiles(root, { TOKEN: "fake-token" })

    expect(read(".gitignore")).toBe(".env.local\n")
  })

  it("refuses to recreate a tracked env file that was deleted", () => {
    write(".env.local", "KEEP=1\n")
    spawnSync("git", ["init", "-q"], { cwd: root })
    spawnSync("git", ["add", ".env.local"], { cwd: root })
    rmSync(join(root, ".env.local"))

    expect(() => writeEnvFiles(root, { TOKEN: "fake-token" })).toThrow("tracked by git")
  })

  it("writes no secrets when git cannot report on a repository", () => {
    write(".git", "gitdir: /nonexistent\n")

    expect(() => writeEnvFiles(root, { TOKEN: "fake-token" })).toThrow("git could not check it")
  })

  it("prefixes only public variables for Expo", () => {
    expect(toExpoEnv({ NEXT_PUBLIC_A: "1", SECRET: "2" })).toEqual({ EXPO_PUBLIC_A: "1", SECRET: "2" })
  })
})

describe("entry wrapping", () => {
  it.each([
    "export default function Root() { return null }\n",
    "export default function () { return null }\n",
    "const Root = () => null\nexport default Root\n",
    "const wrap = (value: () => null) => value\nexport default wrap(() => null)\n",
  ])("wraps the default export once: %s", (source) => {
    const wrapped = wrapDefaultExport(source, "../lib/bootstrap/providers") ?? ""

    expect(wrapped).toContain("export default withBootstrap(")
    expect(wrapped.match(/export default/g)).toHaveLength(1)
    expect(wrapDefaultExport(wrapped, "../lib/bootstrap/providers")).toBe(wrapped)
  })

  it("leaves unsupported export shapes alone", () => {
    expect(wrapDefaultExport("export { Root as default } from \"./root\"\n", "./providers")).toBeUndefined()
  })
})

describe("Expo injection", () => {
  it("injects every supported service without exposing server secrets", async () => {
    expoApp("apps/mobile")
    const opts = options()

    const failures = await injectExpoApp(inspectExpoApp(join(root, "apps/mobile"), root), provisioned(), opts)

    expect(failures).toEqual({})
    expect(provisioned().map((service) => service.id).sort()).toEqual([...ServiceIdSchema.options].sort())
    const env = parse(read("apps/mobile/.env.local"))
    expect(Object.keys(env).filter((key) => key.startsWith("NEXT_PUBLIC_"))).toEqual([])
    expect(Object.keys(env).filter((key) => /^EXPO_PUBLIC_.*(SECRET|SERVICE_ROLE|AUTH_TOKEN)/.test(key)))
      .toEqual([])
    expect(env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY).toBe("fake-publishable")
    expect(env.CLERK_SECRET_KEY).toBe("fake-clerk")

    for (const file of ["resend", "brevo", "ses", "twilio", "telnyx", "turso", "neon", "r2", "s3", "upstash",
      "stripe", "auth", "posthog", "otel", "startup-checks", "startup-platforms"]) {
      expect(existsSync(join(root, `apps/mobile/server/bootstrap/${file}.ts`)), file).toBe(true)
    }
    expect(read("apps/mobile/server/bootstrap/auth.ts")).toContain("plugins: [expo()]")
    expect(read("apps/mobile/server/bootstrap/startup-checks.ts")).not.toContain("NEXT_PUBLIC_")
    expect(read("apps/mobile/app/_layout.tsx")).toContain("export default withBootstrap(RootLayout)")
    expect(read("apps/mobile/lib/bootstrap/providers.tsx")).toContain("<ClerkBootstrapProvider>")
    expect(read("apps/mobile/lib/bootstrap/startup-checks.ts")).toContain("EXPO_PUBLIC_SENTRY_DSN")
    expect(read("apps/mobile/app/platform-lab.tsx")).toContain("\"algolia\"")
    expect(JSON.parse(read("apps/mobile/app.json")).expo.plugins).toContain("@clerk/expo")
    expect(read("apps/mobile/metro.config.js")).toContain("getSentryExpoConfig")
    expect(opts.run).toHaveBeenCalledWith(
      "npx",
      expect.arrayContaining(["expo", "install", "@clerk/expo", "@sentry/react-native"]),
      join(root, "apps/mobile"),
    )
    expect(opts.install).toHaveBeenCalledWith(
      join(root, "apps/mobile"),
      expect.arrayContaining(["stripe", "pg"]),
      undefined,
    )
  })

  it("keeps existing SDK setups and installs server packages in the server workspace", async () => {
    expoApp("apps/mobile", { "@clerk/clerk-expo": "2.0.0" })
    write("apps/mobile/server/package.json", { dependencies: {} })
    write("apps/mobile/server/src/main.ts", "")
    const opts = options({ testHarness: false })

    await injectExpoApp(
      inspectExpoApp(join(root, "apps/mobile"), root),
      provisioned("clerk", "resend"),
      opts,
    )

    expect(existsSync(join(root, "apps/mobile/lib/bootstrap/clerk.tsx"))).toBe(false)
    expect(existsSync(join(root, "apps/mobile/server/src/bootstrap/resend.ts"))).toBe(true)
    expect(opts.run).not.toHaveBeenCalled()
    expect(opts.install).toHaveBeenCalledWith(join(root, "apps/mobile/server"), ["resend"], undefined)
  })

  it("writes only env files and server helpers for bare React Native", async () => {
    write("bare/package.json", { dependencies: { "react-native": "0.88.1" } })
    write("bare/App.tsx", "export default function App() { return null }\n")
    const opts = options()

    const failures = await injectExpoApp(
      inspectExpoApp(join(root, "bare"), root),
      provisioned("sentry", "resend"),
      opts,
    )

    expect(failures).toEqual({})
    expect(read("bare/.env.local")).toContain("EXPO_PUBLIC_SENTRY_DSN")
    expect(existsSync(join(root, "bare/server/bootstrap/resend.ts"))).toBe(true)
    expect(existsSync(join(root, "bare/lib"))).toBe(false)
    expect(existsSync(join(root, "bare/metro.config.js"))).toBe(false)
    expect(read("bare/App.tsx")).not.toContain("withBootstrap")
    expect(opts.run).not.toHaveBeenCalled()
  })

  it("reports a failed client install and writes nothing that imports the SDK", async () => {
    expoApp("apps/mobile")
    const run = vi.fn(async () => {
      throw new Error("offline")
    })

    const failures = await injectExpoApp(
      inspectExpoApp(join(root, "apps/mobile"), root),
      provisioned("stripe"),
      options({ run }),
    )

    expect(failures.stripe).toContain("offline")
    expect(JSON.parse(read("apps/mobile/app.json")).expo.plugins).toEqual(["expo-router"])
    expect(existsSync(join(root, "apps/mobile/lib/bootstrap/stripe.tsx"))).toBe(false)
    expect(read("apps/mobile/lib/bootstrap/providers.tsx")).not.toContain("Stripe")
  })

  it("reports a failed server install for the services that needed it", async () => {
    expoApp("apps/mobile")
    const install = vi.fn(async () => {
      throw new Error("offline")
    })

    const failures = await injectExpoApp(
      inspectExpoApp(join(root, "apps/mobile"), root),
      provisioned("resend", "algolia"),
      options({ install }),
    )

    expect(failures.resend).toContain("offline")
    expect(failures.algolia).toBeUndefined()
  })

  it("leaves an unreadable app.json and a non-js Metro config alone", async () => {
    expoApp("apps/mobile")
    write("apps/mobile/app.json", "{ not json")
    write("apps/mobile/metro.config.cjs", "module.exports = {}\n")

    const failures = await injectExpoApp(
      inspectExpoApp(join(root, "apps/mobile"), root),
      provisioned("sentry"),
      options(),
    )

    expect(failures).toEqual({})
    expect(read("apps/mobile/app.json")).toBe("{ not json")
    expect(existsSync(join(root, "apps/mobile/metro.config.js"))).toBe(false)
  })

  it("edits app.json only when the dynamic config builds on it", async () => {
    expoApp("apps/mobile")
    write("apps/mobile/app.config.ts", "export default { name: \"demo\" }\n")
    const app = inspectExpoApp(join(root, "apps/mobile"), root)

    await injectExpoApp(app, provisioned("sentry"), options())
    expect(JSON.parse(read("apps/mobile/app.json")).expo.plugins).toEqual(["expo-router"])

    write("apps/mobile/app.config.ts", "export default ({ config }) => ({ ...config })\n")
    await injectExpoApp(app, provisioned("sentry"), options())
    expect(JSON.parse(read("apps/mobile/app.json")).expo.plugins).toContain("@sentry/react-native")
  })

  it("passes options to config plugins that require them and uses the local Expo CLI", async () => {
    expoApp("apps/mobile")
    write("node_modules/.bin/expo", "")
    const opts = options()

    await injectExpoApp(inspectExpoApp(join(root, "apps/mobile"), root), provisioned("stripe"), opts)

    expect(JSON.parse(read("apps/mobile/app.json")).expo.plugins)
      .toContainEqual(["@stripe/stripe-react-native", { enableGooglePay: false }])
    expect(opts.run).toHaveBeenCalledWith(
      join(root, "node_modules/.bin/expo"),
      ["install", "@stripe/stripe-react-native"],
      join(root, "apps/mobile"),
    )
  })

  it("adds options to a plugin that expo install registered without them", async () => {
    expoApp("apps/mobile")
    write("apps/mobile/app.json", { expo: { plugins: ["@stripe/stripe-react-native"] } })

    await injectExpoApp(inspectExpoApp(join(root, "apps/mobile"), root), provisioned("stripe"), options())

    expect(JSON.parse(read("apps/mobile/app.json")).expo.plugins)
      .toEqual([["@stripe/stripe-react-native", { enableGooglePay: false }]])
  })

  it("plans Expo apps through the runner in dry-run mode", async () => {
    expoApp("apps/mobile")

    const result = await runBootstrap({
      targetDir: root,
      services: { resend: { enabled: true, domain: "example.com", apiKeyName: "demo" } },
      tokens: { resend: "fake-token" },
      options: {
        dryRun: true,
        skipValidation: true,
        walkthrough: false,
        injectTestHarness: true,
        upgradeNext: false,
        allowUnsupportedNext: false,
      },
    })

    expect(result.failed).toEqual([])
    expect(existsSync(join(root, "apps/mobile/.env.local"))).toBe(false)
  })
})
