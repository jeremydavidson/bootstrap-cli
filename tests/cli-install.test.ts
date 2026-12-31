import { chmodSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

import { afterEach, describe, expect, it, vi } from "vitest"

import {
  invokedBinaryName,
  invokedCommandName,
  isDirectRun,
  readCliVersion,
} from "../src/cli-meta.js"
import { main } from "../src/index.js"
import {
  configureInstalledCommand,
  detectBootstrapCollision,
  ensureInstalledCommandName,
  findCommandAliases,
  findCommandsOnPath,
  isGlobalPackageInstall,
  isValidCommandName,
} from "../src/install-command.js"

const originalPath = process.env.PATH
const originalExitCode = process.exitCode

afterEach(() => {
  process.env.PATH = originalPath
  process.exitCode = originalExitCode
  vi.restoreAllMocks()
})

describe("cli metadata", () => {
  it("reads the package version", () => {
    const pkg = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")) as {
      version: string
    }
    expect(readCliVersion(pathToFileURL(join(process.cwd(), "src", "cli-meta.ts")).href))
      .toBe(pkg.version)
  })

  it("uses the invoked binary name", () => {
    expect(invokedCommandName(["node", "/usr/local/bin/bootstrap"])).toBe("bootstrap")
    expect(invokedCommandName(["node", "/tmp/crossing-bootstrap"])).toBe("crossing-bootstrap")
    expect(invokedCommandName(["node", "/repo/dist/index.js"])).toBe("bootstrap")
    expect(invokedBinaryName(["node", "/repo/dist/index.js"])).toBeUndefined()
  })

  it("treats npm bin symlinks as a direct CLI run", () => {
    const root = mkdtempSync(join(tmpdir(), "bootstrap-cli-run-"))
    const entry = join(root, "index.js")
    const link = join(root, "bootstrap")
    writeFileSync(entry, "export {}\n")
    symlinkSync(entry, link)
    expect(isDirectRun(pathToFileURL(entry).href, link)).toBe(true)
  })
})

describe("command collision detection", () => {
  it("finds executables on PATH and aliases in shell rc files", () => {
    const root = mkdtempSync(join(tmpdir(), "bootstrap-cli-path-"))
    const binDir = join(root, "bin")
    mkdirSync(binDir)
    const foreign = join(binDir, "bootstrap")
    writeFileSync(foreign, "#!/bin/sh\nexit 0\n")
    chmodSync(foreign, 0o755)
    writeFileSync(join(root, ".zshrc"), "alias bootstrap='echo taken'\n")

    expect(findCommandsOnPath("bootstrap", { PATH: binDir })).toEqual([foreign])
    expect(findCommandAliases("bootstrap", root)).toEqual([join(root, ".zshrc")])
    expect(isValidCommandName("crossing-bootstrap")).toBe(true)
    expect(isValidCommandName("1bad")).toBe(false)
    expect(isGlobalPackageInstall({ npm_config_global: "true" })).toBe(true)
    expect(isGlobalPackageInstall({ npm_command: "link" })).toBe(true)
    expect(isGlobalPackageInstall({})).toBe(false)
  })

  it("ignores this package's own bootstrap shim", () => {
    const root = mkdtempSync(join(tmpdir(), "bootstrap-cli-own-"))
    const distDir = join(root, "dist")
    const binDir = join(root, "bin")
    mkdirSync(distDir)
    mkdirSync(binDir)
    const ourEntry = join(distDir, "index.js")
    writeFileSync(ourEntry, "#!/usr/bin/env node\n")
    chmodSync(ourEntry, 0o755)
    symlinkSync(ourEntry, join(binDir, "bootstrap"))

    expect(detectBootstrapCollision(ourEntry, { PATH: binDir }, root)).toEqual({
      commands: [],
      aliases: [],
    })
  })
})

describe("configureInstalledCommand", () => {
  it("skips local installs", async () => {
    const result = await configureInstalledCommand({
      io: { env: {}, stdinIsTty: false, prompt: async () => "", log: () => {}, warn: () => {} },
    })
    expect(result.skipped).toBe(true)
    expect(result.reason).toBe("local")
  })

  it("skips collision checks for help, npx, and non-bootstrap invocations", async () => {
    await expect(ensureInstalledCommandName(["node", "/usr/local/bin/bootstrap", "--help"]))
      .resolves.toMatchObject({ skipped: true, reason: "meta" })
    await expect(ensureInstalledCommandName(["node", "/repo/dist/index.js"]))
      .resolves.toMatchObject({ skipped: true, reason: "not-bootstrap" })
    await expect(ensureInstalledCommandName([
      "node",
      "/tmp/_npx/123/node_modules/.bin/bootstrap",
    ])).resolves.toMatchObject({ skipped: true, reason: "local-bin" })
  })

  it("renames the command when bootstrap is already on PATH", async () => {
    const root = mkdtempSync(join(tmpdir(), "bootstrap-cli-rename-"))
    const packageRoot = join(root, "pkg")
    const distDir = join(packageRoot, "dist")
    const prefix = join(root, "prefix")
    const pathBin = join(root, "path-bin")
    const globalBin = join(prefix, "bin")
    mkdirSync(distDir, { recursive: true })
    mkdirSync(pathBin)
    mkdirSync(globalBin, { recursive: true })

    const ourEntry = join(distDir, "index.js")
    writeFileSync(ourEntry, "#!/usr/bin/env node\n")
    chmodSync(ourEntry, 0o755)
    symlinkSync(ourEntry, join(globalBin, "bootstrap"))

    const foreign = join(pathBin, "bootstrap")
    writeFileSync(foreign, "#!/bin/sh\nexit 0\n")
    chmodSync(foreign, 0o755)

    const logs: string[] = []
    const result = await configureInstalledCommand({
      packageRoot,
      io: {
        env: {
          npm_config_global: "true",
          npm_config_prefix: prefix,
          PATH: `${pathBin}:${globalBin}`,
          HOME: root,
        },
        stdinIsTty: true,
        prompt: async () => "1",
        log: (message) => logs.push(message),
        warn: () => {},
      },
    })

    expect(result.commandName).toBe("crossing-bootstrap")
    expect(result.renamed).toBe(true)
    expect(findCommandsOnPath("crossing-bootstrap", { PATH: globalBin })).toHaveLength(1)
    expect(findCommandsOnPath("bootstrap", { PATH: globalBin })).toHaveLength(0)
    expect(logs).toContain("Installed command: crossing-bootstrap")
  })
})

describe("CLI help and version", () => {
  it("prints the installed version for --version, -v, and -V", async () => {
    const pkg = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")) as {
      version: string
    }
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true)

    for (const flag of ["--version", "-v", "-V"]) {
      write.mockClear()
      await main(["node", "bootstrap", flag])
      expect(write.mock.calls.map((call) => String(call[0])).join("")).toContain(pkg.version)
    }
  })

  it("prints usage for --help", async () => {
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true)
    await main(["node", "bootstrap", "--help"])
    const output = write.mock.calls.map((call) => String(call[0])).join("")
    expect(output).toContain("Usage: bootstrap")
    expect(output).toContain("--help")
    expect(output).toContain("--version")
    expect(output).toContain("-V")
  })
})
