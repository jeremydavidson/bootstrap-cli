import type { Dirent } from "node:fs"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"

const SKIP_DIR_NAMES = new Set([
  "node_modules",
  "bower_components",
  "coverage",
  "dist",
  "build",
  "out",
])

const MAX_SCAN_DEPTH = 6

/**
 * The package.json fields app discovery reads.
 */
export interface PackageManifest {
  name?: string
  main?: string
  dependencies: Record<string, string>
  devDependencies: Record<string, string>
}

/**
 * Visits the scan root and every nested project directory, skipping build output,
 * installed packages, and dot directories.
 *
 * @param scanRoot - Directory to start from.
 * @param visit - Called with each directory and the names of its entries.
 */
export function walkProjectDirectories(
  scanRoot: string,
  visit: (dir: string, names: Set<string>) => void,
): void {
  const walk = (dir: string, depth: number): void => {
    let entries: Dirent[]
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    visit(dir, new Set(entries.map((entry) => entry.name)))
    if (depth === MAX_SCAN_DEPTH) {
      return
    }
    for (const entry of entries) {
      if (entry.isDirectory() && !entry.name.startsWith(".") && !SKIP_DIR_NAMES.has(entry.name)) {
        walk(join(dir, entry.name), depth + 1)
      }
    }
  }
  walk(resolve(scanRoot), 0)
}

/**
 * Reads a directory's package.json, or undefined when it is missing or invalid.
 */
export function readPackageManifest(dir: string): PackageManifest | undefined {
  const file = join(dir, "package.json")
  if (!existsSync(file)) {
    return undefined
  }
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<PackageManifest> | null
    if (!parsed || typeof parsed !== "object") {
      return undefined
    }
    return {
      name: parsed.name,
      main: parsed.main,
      dependencies: parsed.dependencies ?? {},
      devDependencies: parsed.devDependencies ?? {},
    }
  } catch {
    return undefined
  }
}
