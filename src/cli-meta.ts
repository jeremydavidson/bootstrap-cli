import { existsSync, readFileSync, realpathSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

/**
 * Default command name installed by `npm i -g` and `npm link`.
 */
export const DEFAULT_COMMAND_NAME = "bootstrap"

/**
 * Alternate command names offered when `bootstrap` is already taken.
 */
export const SUGGESTED_COMMAND_NAMES = ["crossing-bootstrap", "tool-bootstrap"] as const

/**
 * Reads the package version from the nearest package.json.
 *
 * @param fromUrl - Module URL used to locate the package root.
 * @returns Semver string from package.json, or `0.0.0` when missing.
 */
export function readCliVersion(fromUrl: string = import.meta.url): string {
  const here = dirname(fileURLToPath(fromUrl))
  const candidates = [join(here, "..", "package.json"), join(here, "package.json")]
  for (const candidate of candidates) {
    if (!existsSync(candidate)) {
      continue
    }
    const parsed = JSON.parse(readFileSync(candidate, "utf8")) as { version?: unknown }
    if (typeof parsed.version === "string" && parsed.version.length > 0) {
      return parsed.version
    }
  }
  return "0.0.0"
}

/**
 * Resolves the command name the user invoked, falling back to `bootstrap`.
 *
 * @param argv - Process argv including node and script path.
 * @returns Basename of the invoked binary without Windows extensions.
 */
export function invokedCommandName(argv: readonly string[] = process.argv): string {
  return invokedBinaryName(argv) ?? DEFAULT_COMMAND_NAME
}

/**
 * Returns the invoked executable basename, or undefined when launched as `index.js`.
 *
 * @param argv - Process argv including node and script path.
 * @returns Command basename without Windows extensions.
 */
export function invokedBinaryName(argv: readonly string[] = process.argv): string | undefined {
  const invoked = argv[1]
  if (!invoked) {
    return undefined
  }
  const base = basename(invoked).replace(/\.(cjs|mjs|js|cmd|ps1|exe)$/i, "")
  if (base === "index" || base.length === 0) {
    return undefined
  }
  return base
}

/**
 * True when this module is executed as a CLI entry, including through npm bin symlinks.
 *
 * @param metaUrl - `import.meta.url` of the entry module.
 * @param argv1 - `process.argv[1]`, which may be a symlink created by npm.
 * @returns Whether the current process was launched as this CLI.
 */
export function isDirectRun(metaUrl: string, argv1: string | undefined): boolean {
  if (!argv1) {
    return false
  }
  try {
    return realpathSync(fileURLToPath(metaUrl)) === realpathSync(argv1)
  } catch {
    return metaUrl === pathToFileURL(argv1).href
  }
}
