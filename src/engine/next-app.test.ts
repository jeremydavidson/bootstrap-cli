import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import { findEntrypoint } from "./ast.js"
import { detectPackageManager } from "./installer.js"
import {
  classifyNextMajor,
  describeNextApp,
  describeNextAppDetail,
  discoverNextApps,
  enforceNextVersionPolicy,
  findSupportedNextConfig,
  nextSpecifierMajor,
  nextUpgradeInvocation,
  nextVersionAction,
  parseNextConfigHints,
  resolveNextInjectionPlan,
  resolveNextRouterLayout,
  runNextUpgrade,
  runProcess,
} from "./next-app.js"
import { runBootstrap } from "./runner.js"
import { resolveStartupPathLayout } from "./startup-checks.js"
import { resolveHarnessAppDir } from "./test-harness.js"

function writePackage(dir: string, nextSpec: string, name = "app"): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name, dependencies: { next: nextSpec } }),
    "utf8",
  )
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("next version classification", () => {
  it("reads majors from common package.json specifiers", () => {
    expect(nextSpecifierMajor("^15.2.4")).toBe(15)
    expect(nextSpecifierMajor("~16.1.0")).toBe(16)
    expect(nextSpecifierMajor("14.2.5")).toBe(14)
    expect(nextSpecifierMajor("15")).toBe(15)
    expect(nextSpecifierMajor("npm:next@16.0.1")).toBe(16)
    expect(nextSpecifierMajor("workspace:*")).toBeUndefined()
    expect(nextSpecifierMajor("catalog:")).toBeUndefined()
    expect(nextSpecifierMajor(undefined)).toBeUndefined()
  })

  it("treats Next.js 15 and 16 as supported", () => {
    expect(classifyNextMajor(15)).toBe("supported")
    expect(classifyNextMajor(16)).toBe("supported")
    expect(classifyNextMajor(14)).toBe("below")
    expect(classifyNextMajor(17)).toBe("above")
    expect(classifyNextMajor(undefined)).toBe("unknown")
  })

  it("offers an upgrade only when the app is older than 15", () => {
    expect(nextVersionAction("below", { upgradeNext: false, allowUnsupportedNext: false })).toBe("ask-upgrade")
    expect(nextVersionAction("below", { upgradeNext: true, allowUnsupportedNext: false })).toBe("upgrade")
    expect(nextVersionAction("above", { upgradeNext: true, allowUnsupportedNext: false })).toBe("ask-newer")
    expect(nextVersionAction("above", { upgradeNext: false, allowUnsupportedNext: true })).toBe("allow")
    expect(nextVersionAction("supported", { upgradeNext: true, allowUnsupportedNext: false })).toBe("continue")
    expect(nextVersionAction("unknown", { upgradeNext: false, allowUnsupportedNext: false })).toBe("continue")
  })
})

describe("next config hints", () => {
  it("reads pageExtensions, distDir, and an ignored appDir path", () => {
    const hints = parseNextConfigHints(`
      const nextConfig = {
        distDir: "dist",
        pageExtensions: ["page.tsx", "page.ts"],
        appDir: "custom-app",
        webpack: (config) => config,
        experimental: { turbopack: {} },
      }
    `)
    expect(hints.pageExtensions).toEqual(["page.tsx", "page.ts"])
    expect(hints.distDir).toBe("dist")
    expect(hints.ignoredAppDir).toBe("custom-app")
    expect(hints.hasWebpackConfig).toBe(true)
    expect(hints.hasExperimentalTurbopack).toBe(true)
  })

  it("keeps the default page extensions when the config omits them", () => {
    expect(parseNextConfigHints("export default {}").pageExtensions).toEqual(["tsx", "ts", "jsx", "js"])
  })
})

describe("next app discovery", () => {
  it("finds every Next.js app in a monorepo and ignores node_modules", () => {
    const root = mkdtempSync(join(tmpdir(), "next-mono-"))
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "mono", private: true }), "utf8")
    writeFileSync(join(root, "pnpm-lock.yaml"), "", "utf8")

    const web = join(root, "packages/web")
    writePackage(web, "workspace:*", "@acme/web")
    mkdirSync(join(web, "src/app"), { recursive: true })
    writeFileSync(join(web, "src/app/layout.page.tsx"), "export default function Layout() { return null }\n", "utf8")
    writeFileSync(
      join(web, "next.config.mjs"),
      `const nextConfig = { pageExtensions: ["page.tsx", "page.ts"], distDir: "dist", appDir: "custom-app" }
export default nextConfig
`,
      "utf8",
    )
    mkdirSync(join(web, "node_modules/next"), { recursive: true })
    writeFileSync(
      join(web, "node_modules/next/package.json"),
      JSON.stringify({ name: "next", version: "16.1.2" }),
      "utf8",
    )
    mkdirSync(join(root, "node_modules/decoy"), { recursive: true })
    writeFileSync(join(root, "node_modules/decoy/next.config.js"), "module.exports = {}\n", "utf8")

    const portal = join(root, "packages/portal")
    writePackage(portal, "15.2.0", "@acme/portal")
    mkdirSync(join(portal, "app"), { recursive: true })
    mkdirSync(join(portal, "src/app"), { recursive: true })
    writeFileSync(join(portal, "app/layout.tsx"), "export default function Layout() { return null }\n", "utf8")
    writeFileSync(join(portal, "next.config.js"), "module.exports = {}\n", "utf8")
    writeFileSync(join(portal, "next.config.ts"), "export default {}\n", "utf8")
    writeFileSync(join(portal, "middleware.ts"), "export function middleware() { return undefined }\n", "utf8")

    const apps = discoverNextApps(root)
    expect(apps.map((app) => app.relativeRoot)).toEqual(["packages/portal", "packages/web"])

    const portalApp = apps[0]
    const webApp = apps[1]
    expect(portalApp?.configFile).toBe("next.config.js")
    expect(portalApp?.extraConfigFiles).toContain("next.config.ts")
    expect(portalApp?.layout.appDir).toBe("app")
    expect(portalApp?.layout.shadowedAppDir).toBe(true)
    expect(portalApp?.versionSupport).toBe("supported")
    expect(portalApp?.nextVersion).toBe("15.2.0")
    expect(describeNextAppDetail(portalApp!)).toContain("middleware.ts")

    expect(webApp?.configFile).toBe("next.config.mjs")
    expect(webApp?.layout.appDir).toBe("src/app")
    expect(webApp?.layout.entryFile).toBe("src/app/layout.page.tsx")
    expect(webApp?.nextVersion).toBe("16.1.2")
    expect(webApp?.versionSupport).toBe("supported")
    expect(webApp?.warnings.some((warning) => warning.includes("custom-app"))).toBe(true)
    expect(describeNextApp(webApp!)).toContain("packages/web")
    expect(findEntrypoint(web)).toContain("layout.page.tsx")
    expect(resolveHarnessAppDir(portal)).toBe("app")
    expect(resolveStartupPathLayout(web).instrumentationFile).toBe("src/instrumentation.page.tsx")
  })

  it("reads next from devDependencies when dependencies omit it", () => {
    const root = mkdtempSync(join(tmpdir(), "next-dev-dep-"))
    mkdirSync(join(root, "app"), { recursive: true })
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({ name: "web", devDependencies: { next: "15.0.1" } }),
      "utf8",
    )
    writeFileSync(join(root, "next.config.ts"), "export default {}\n", "utf8")
    const [app] = discoverNextApps(root)
    expect(app?.nextVersion).toBe("15.0.1")
    expect(app?.versionSupport).toBe("supported")
  })

  it("prefers an installed Next.js version over the declared range", () => {
    const root = mkdtempSync(join(tmpdir(), "next-installed-"))
    writePackage(root, "^16.0.0")
    writeFileSync(join(root, "next.config.ts"), "export default {}\n", "utf8")
    mkdirSync(join(root, "node_modules/next"), { recursive: true })
    writeFileSync(
      join(root, "node_modules/next/package.json"),
      JSON.stringify({ version: "14.2.15" }),
      "utf8",
    )
    const [app] = discoverNextApps(root)
    expect(app?.nextVersion).toBe("14.2.15")
    expect(app?.versionSupport).toBe("below")
  })

  it("loads next.config.mts and warns about unsupported cjs configs", () => {
    const root = mkdtempSync(join(tmpdir(), "next-mts-"))
    writePackage(root, "16.0.0")
    mkdirSync(join(root, "app"), { recursive: true })
    writeFileSync(join(root, "next.config.mts"), "export default {}\n", "utf8")
    expect(findSupportedNextConfig(root)).toBe("next.config.mts")

    const cjs = mkdtempSync(join(tmpdir(), "next-cjs-"))
    writePackage(cjs, "16.0.0")
    writeFileSync(join(cjs, "next.config.cjs"), "module.exports = {}\n", "utf8")
    const [app] = discoverNextApps(cjs)
    expect(app?.configFile).toBeUndefined()
    expect(app?.rejectedConfigFile).toBe("next.config.cjs")
    expect(app?.warnings.some((warning) => warning.includes("not loaded"))).toBe(true)
  })

  it("places instrumentation under src when that directory exists", () => {
    const root = mkdtempSync(join(tmpdir(), "next-src-inst-"))
    mkdirSync(join(root, "app"), { recursive: true })
    mkdirSync(join(root, "src/components"), { recursive: true })
    writeFileSync(join(root, "next.config.ts"), "export default {}\n", "utf8")
    const layout = resolveNextRouterLayout(root)
    expect(layout.appDir).toBe("app")
    expect(layout.hasSrcDir).toBe(true)
    expect(layout.instrumentationFile).toBe("src/instrumentation.ts")
    expect(resolveStartupPathLayout(root).instrumentationFile).toBe("src/instrumentation.ts")
  })

  it("uses an existing instrumentation file that matches pageExtensions", () => {
    const root = mkdtempSync(join(tmpdir(), "next-inst-js-"))
    mkdirSync(join(root, "app"), { recursive: true })
    writeFileSync(join(root, "instrumentation.js"), "export function register() {}\n", "utf8")
    writeFileSync(
      join(root, "next.config.js"),
      "module.exports = { pageExtensions: ['js', 'jsx'] }\n",
      "utf8",
    )
    expect(resolveNextRouterLayout(root).instrumentationFile).toBe("instrumentation.js")
  })

  it("does not walk a directory that has no project markers", () => {
    const root = mkdtempSync(join(tmpdir(), "next-empty-"))
    mkdirSync(join(root, "packages/web"), { recursive: true })
    writeFileSync(join(root, "packages/web/next.config.js"), "module.exports = {}\n", "utf8")
    expect(discoverNextApps(root)).toEqual([])
  })

  it("selects requested apps and rejects an unknown path", () => {
    const root = mkdtempSync(join(tmpdir(), "next-select-"))
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "mono" }), "utf8")
    for (const name of ["web", "portal"]) {
      const dir = join(root, "packages", name)
      writePackage(dir, "16.0.0", name)
      mkdirSync(join(dir, "app"), { recursive: true })
      writeFileSync(join(dir, "next.config.ts"), "export default {}\n", "utf8")
    }

    const plan = resolveNextInjectionPlan(root, ["packages/web"])
    expect(plan.apps.map((app) => app.relativeRoot)).toEqual(["packages/web"])
    expect(plan.roots).toEqual([join(root, "packages/web")])

    expect(() => resolveNextInjectionPlan(root, undefined)).toThrow(/packages\/portal/)
    expect(() => resolveNextInjectionPlan(root, ["packages/missing"])).toThrow(/packages\/missing/)
    expect(() => resolveNextInjectionPlan(root, ["../outside"])).toThrow(/outside/)

    const singleRoot = mkdtempSync(join(tmpdir(), "next-one-"))
    writeFileSync(join(singleRoot, "package.json"), JSON.stringify({ name: "mono" }), "utf8")
    const onlyDir = join(singleRoot, "packages/web")
    writePackage(onlyDir, "16.0.0", "web")
    mkdirSync(join(onlyDir, "app"), { recursive: true })
    writeFileSync(join(onlyDir, "next.config.ts"), "export default {}\n", "utf8")
    const auto = resolveNextInjectionPlan(singleRoot, undefined)
    expect(auto.apps.map((app) => app.relativeRoot)).toEqual(["packages/web"])
  })

  it("keeps the target directory when no Next.js app exists", () => {
    const root = mkdtempSync(join(tmpdir(), "next-plain-"))
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "lib" }), "utf8")
    const plan = resolveNextInjectionPlan(root, undefined)
    expect(plan.apps).toEqual([])
    expect(plan.roots).toEqual([root])
  })

  it("detects a parent workspace lockfile from an app directory", () => {
    const root = mkdtempSync(join(tmpdir(), "next-lock-"))
    writeFileSync(join(root, "yarn.lock"), "", "utf8")
    const app = join(root, "packages/web")
    mkdirSync(app, { recursive: true })
    expect(detectPackageManager(app)).toBe("yarn")
  })
})

describe("next upgrade policy", () => {
  it("builds the official codemod command for each package manager", () => {
    expect(nextUpgradeInvocation("npm")).toEqual({
      command: "npx",
      args: ["--yes", "@next/codemod@canary", "upgrade", "latest", "--yes"],
    })
    expect(nextUpgradeInvocation("pnpm").command).toBe("pnpm")
    expect(nextUpgradeInvocation("pnpm").args[0]).toBe("dlx")
    expect(nextUpgradeInvocation("yarn").args[0]).toBe("dlx")
    expect(nextUpgradeInvocation("bun").command).toBe("bunx")
  })

  it("runs a command and reports a non-zero exit", async () => {
    const dir = mkdtempSync(join(tmpdir(), "next-proc-"))
    await expect(runProcess(process.execPath, ["-e", "process.exit(0)"], dir)).resolves.toBeUndefined()
    await expect(runProcess(process.execPath, ["-e", "process.exit(3)"], dir)).rejects.toThrow(/code 3/)
    await expect(runProcess("definitely-not-a-real-binary-xyz", [], dir)).rejects.toThrow()
  })

  it("invokes the codemod runner with the app directory", async () => {
    const dir = mkdtempSync(join(tmpdir(), "next-upgrade-run-"))
    const run = vi.fn(async () => undefined)
    await runNextUpgrade(dir, "npm", run)
    expect(run).toHaveBeenCalledWith(
      "npx",
      ["--yes", "@next/codemod@canary", "upgrade", "latest", "--yes"],
      dir,
    )
  })

  it("upgrades an older Next.js app and re-reads the new version", async () => {
    const root = mkdtempSync(join(tmpdir(), "next-upgrade-"))
    writePackage(root, "14.2.5")
    mkdirSync(join(root, "app"), { recursive: true })
    writeFileSync(join(root, "next.config.js"), "module.exports = {}\n", "utf8")
    const [app] = discoverNextApps(root)
    expect(app?.versionSupport).toBe("below")

    const upgraded = await enforceNextVersionPolicy(
      root,
      [app!],
      { upgradeNext: true, allowUnsupportedNext: false },
      async (appRoot) => {
        writePackage(appRoot, "16.0.1")
      },
    )
    expect(upgraded[0]?.versionSupport).toBe("supported")
    expect(upgraded[0]?.nextVersion).toBe("16.0.1")
  })

  it("does not run the codemod when Next.js is newer than 16", async () => {
    const root = mkdtempSync(join(tmpdir(), "next-future-"))
    writePackage(root, "17.0.0")
    writeFileSync(join(root, "next.config.ts"), "export default {}\n", "utf8")
    mkdirSync(join(root, "app"), { recursive: true })
    const [app] = discoverNextApps(root)
    const upgrade = vi.fn(async () => undefined)
    await expect(enforceNextVersionPolicy(
      root,
      [app!],
      { upgradeNext: true, allowUnsupportedNext: false },
      upgrade,
    )).rejects.toThrow(/newer than the supported range/)
    expect(upgrade).not.toHaveBeenCalled()

    const allowed = await enforceNextVersionPolicy(
      root,
      [app!],
      { upgradeNext: false, allowUnsupportedNext: true },
      upgrade,
    )
    expect(allowed[0]?.versionSupport).toBe("above")
  })

  it("stops a bootstrap run before provisioning when Next.js is too old", async () => {
    const root = mkdtempSync(join(tmpdir(), "next-old-run-"))
    writePackage(root, "13.5.0")
    mkdirSync(join(root, "app"), { recursive: true })
    writeFileSync(join(root, "next.config.mjs"), "export default {}\n", "utf8")
    const fetchSpy = vi.fn()
    globalThis.fetch = fetchSpy as unknown as typeof fetch

    await expect(runBootstrap({
      targetDir: root,
      services: {
        sentry: {
          enabled: true,
          mode: "create",
          orgSlug: "acme",
          projectName: "web",
          platform: "javascript-nextjs",
        },
      },
      tokens: { sentry: "sntrys_test" },
      options: {
        dryRun: true,
        skipValidation: true,
        walkthrough: false,
        injectTestHarness: false,
        upgradeNext: false,
        allowUnsupportedNext: false,
      },
    })).rejects.toThrow(/15\.x-16\.x/)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it("names only the selected Next.js app during a dry run", async () => {
    const root = mkdtempSync(join(tmpdir(), "next-dry-"))
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "mono" }), "utf8")
    writeFileSync(join(root, "package-lock.json"), "{}", "utf8")
    for (const name of ["web", "portal"]) {
      const dir = join(root, "packages", name)
      writePackage(dir, "16.0.0", name)
      mkdirSync(join(dir, "src/app"), { recursive: true })
      writeFileSync(join(dir, "next.config.mjs"), "export default {}\n", "utf8")
    }

    const info = vi.spyOn(console, "log").mockImplementation(() => undefined)
    await runBootstrap({
      targetDir: root,
      services: {
        sentry: {
          enabled: true,
          mode: "create",
          orgSlug: "acme",
          projectName: "web",
          platform: "javascript-nextjs",
        },
      },
      tokens: { sentry: "sntrys_test" },
      options: {
        dryRun: true,
        skipValidation: true,
        walkthrough: false,
        injectTestHarness: true,
        nextApps: ["packages/web"],
        upgradeNext: false,
        allowUnsupportedNext: false,
      },
    })
    const messages = info.mock.calls.map((call) => String(call[1] ?? call[0]))
    expect(messages.some((message) => message.includes("packages/web"))).toBe(true)
    expect(messages.some((message) => message.includes("packages/portal"))).toBe(false)
    expect(messages.some((message) => message.includes("platform test harness into packages/web"))).toBe(true)
  })
})
