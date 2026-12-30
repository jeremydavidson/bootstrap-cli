import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"

import { logger } from "../ui/logger.js"
import { readEnvFile, serializeEnv } from "./env.js"

const ENV_FILES = [".env", ".env.local"]

/**
 * Picks the directory whose env files an Expo app reads: the app itself when it has
 * any, otherwise the nearest workspace ancestor that already holds EXPO_PUBLIC_ values.
 *
 * @param appDir - Expo app directory.
 * @param scanRoot - Highest directory that may be chosen.
 */
export function resolveEnvHome(appDir: string, scanRoot: string): string {
  const app = resolve(appDir)
  const stop = resolve(scanRoot)
  if (ENV_FILES.some((name) => existsSync(join(app, name)))) {
    return app
  }
  let dir = app
  while (dir !== stop && dirname(dir) !== dir) {
    dir = dirname(dir)
    const holdsExpoEnv = [...ENV_FILES, ".env.example"].some((name) =>
      Object.keys(readEnvFile(join(dir, name))).some((key) => key.startsWith("EXPO_PUBLIC_")))
    if (holdsExpoEnv) {
      return dir
    }
  }
  return app
}

/**
 * Upserts values into every existing .env and .env.local in a directory (creating
 * .env.local when neither is writable) and lists new keys in .env.example.
 * Files tracked by git, or whose status git cannot report, are never given secrets.
 *
 * @param home - Directory returned by {@link resolveEnvHome}.
 * @param updates - Env values to write.
 * @returns Paths that received values.
 */
export function writeEnvFiles(home: string, updates: Record<string, string>): string[] {
  if (Object.keys(updates).length === 0) {
    return []
  }
  const targets = ENV_FILES.map((name) => join(home, name)).filter((path) => {
    if (!existsSync(path)) {
      return false
    }
    if (isTracked(path)) {
      logger.warn(`${path} is tracked by git or git could not check it, so no values were written to it`)
      return false
    }
    return true
  })
  if (targets.length === 0) {
    const fallback = join(home, ".env.local")
    if (isTracked(fallback)) {
      throw new Error(`${fallback} is tracked by git or git could not check it; fix that before writing secrets`)
    }
    targets.push(fallback)
  }
  for (const path of targets) {
    ensureIgnored(path)
    upsertFile(path, updates)
    logger.success(`Updated ${path}`)
  }
  const example = join(home, ".env.example")
  if (existsSync(example)) {
    const known = readEnvFile(example)
    const missing = Object.fromEntries(
      Object.keys(updates).filter((key) => !(key in known)).map((key) => [key, ""]),
    )
    if (Object.keys(missing).length > 0) {
      upsertFile(example, missing)
    }
  }
  return targets
}

function upsertFile(path: string, updates: Record<string, string>): void {
  const original = existsSync(path) ? readFileSync(path, "utf8").replace(/\n$/, "") : undefined
  writeFileSync(path, serializeEnv(readEnvFile(path), updates, original), "utf8")
}

function git(path: string, args: string[]): number | null {
  return spawnSync("git", [...args, "--", basename(path)], { cwd: dirname(path), stdio: "ignore" }).status
}

function insideRepository(path: string): boolean {
  let dir = dirname(resolve(path))
  while (!existsSync(join(dir, ".git"))) {
    if (dirname(dir) === dir) {
      return false
    }
    dir = dirname(dir)
  }
  return true
}

/**
 * Treats a file as tracked whenever git cannot say otherwise, so a broken or
 * refused git never results in secrets being written into a committed file.
 */
function isTracked(path: string): boolean {
  return insideRepository(path) && git(path, ["ls-files", "--error-unmatch"]) !== 1
}

function ensureIgnored(path: string): void {
  if (git(path, ["check-ignore", "-q"]) === 0) {
    return
  }
  const ignore = join(dirname(path), ".gitignore")
  const current = existsSync(ignore) ? readFileSync(ignore, "utf8") : ""
  if (current.split(/\r?\n/).includes(basename(path))) {
    return
  }
  const separator = current === "" || current.endsWith("\n") ? "" : "\n"
  writeFileSync(ignore, `${current}${separator}${basename(path)}\n`, "utf8")
  logger.info(`Added ${basename(path)} to ${ignore}`)
}
