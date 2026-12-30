import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { dirname, join, resolve } from "node:path"

import { logger } from "../ui/logger.js"

/**
 * Supported Node package managers detected from lockfiles.
 */
export type PackageManager = "pnpm" | "npm" | "yarn" | "bun"

/**
 * Lockfile filenames mapped to their package managers.
 */
const LOCKFILE_MAP: Array<{ file: string; manager: PackageManager }> = [
  { file: "pnpm-lock.yaml", manager: "pnpm" },
  { file: "yarn.lock", manager: "yarn" },
  { file: "bun.lockb", manager: "bun" },
  { file: "bun.lock", manager: "bun" },
  { file: "package-lock.json", manager: "npm" },
]

/**
 * Detects the package manager from the nearest lockfile, walking up from the app directory.
 * Monorepo apps keep the lockfile at the workspace root.
 */
export function detectPackageManager(
  targetDir: string,
  preferred?: PackageManager,
): PackageManager {
  if (preferred) {
    return preferred
  }
  let dir = resolve(targetDir)
  while (true) {
    for (const entry of LOCKFILE_MAP) {
      if (existsSync(join(dir, entry.file))) {
        return entry.manager
      }
    }
    const parent = dirname(dir)
    if (parent === dir) {
      return "npm"
    }
    dir = parent
  }
}

/**
 * Builds install args.
 */
function buildInstallArgs(
  manager: PackageManager,
  packages: string[],
): string[] {
  switch (manager) {
  case "pnpm":
    return ["add", ...packages]
  case "yarn":
    return ["add", ...packages]
  case "bun":
    return ["add", ...packages]
  case "npm":
  default:
    return ["install", ...packages, "--save"]
  }
}

/**
 * Environment for package manager child processes. npx exports the user's
 * allow-scripts setting, which npm then rejects for project installs.
 */
export function installEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(([key]) => key.toLowerCase() !== "npm_config_allow_scripts"),
  )
}

/**
 * Quotes arguments that cmd.exe would read as operators, such as the `<` and `^`
 * in version ranges, when a command runs through a Windows shell.
 */
export function quoteForShell(args: string[], platform: NodeJS.Platform = process.platform): string[] {
  return platform === "win32"
    ? args.map((arg) => (/[<>^|&]/.test(arg) ? `"${arg}"` : arg))
    : args
}

/**
 * Installs the given packages using the detected package manager.
 */
export async function installPackages(
  targetDir: string,
  packages: string[],
  preferred?: PackageManager,
  dryRun = false,
): Promise<PackageManager> {
  const unique = [...new Set(packages.filter(Boolean))]
  if (unique.length === 0) {
    return detectPackageManager(targetDir, preferred)
  }

  const manager = detectPackageManager(targetDir, preferred)
  const args = buildInstallArgs(manager, unique)

  if (dryRun) {
    logger.info(`[dry-run] ${manager} ${args.join(" ")}`)
    return manager
  }

  logger.info(`Installing ${unique.join(", ")} with ${manager}…`)

  await new Promise<void>((resolve, reject) => {
    const child = spawn(manager, quoteForShell(args), {
      cwd: targetDir,
      env: installEnv(),
      stdio: "inherit",
      shell: process.platform === "win32",
    })
    child.on("error", reject)
    child.on("close", (code) => {
      if (code === 0) {
        resolve()
      } else {
        reject(new Error(`${manager} exited with code ${code}`))
      }
    })
  })

  logger.success(`Installed dependencies via ${manager}`)
  return manager
}
