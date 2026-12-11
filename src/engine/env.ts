import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { parse as parseDotenv } from "dotenv"

/**
 * Resolves the preferred env file path for a target project directory.
 */
export function resolveEnvPath(targetDir: string): string {
  const candidates = [".env.local", ".env"]
  for (const name of candidates) {
    const fullPath = join(targetDir, name)
    if (existsSync(fullPath)) {
      return fullPath
    }
  }
  return join(targetDir, ".env.local")
}

/**
 * Reads and parses a dotenv file into a key/value map.
 */
export function readEnvFile(filePath: string): Record<string, string> {
  if (!existsSync(filePath)) {
    return {}
  }
  const content = readFileSync(filePath, "utf8")
  const parsed = parseDotenv(content)
  const result: Record<string, string> = {}
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value === "string") {
      result[key] = value
    }
  }
  return result
}

/**
 * Serializes env vars preserving unrelated keys and appending/updating provided ones.
 */
export function serializeEnv(
  existing: Record<string, string>,
  updates: Record<string, string>,
  originalContent?: string,
): string {
  const merged = { ...existing, ...updates }
  const lines: string[] = []
  const written = new Set<string>()

  if (originalContent) {
    for (const line of originalContent.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (trimmed === "" || trimmed.startsWith("#")) {
        lines.push(line)
        continue
      }
      const eqIndex = line.indexOf("=")
      if (eqIndex === -1) {
        lines.push(line)
        continue
      }
      const key = line.slice(0, eqIndex).trim()
      if (key in updates) {
        lines.push(`${key}=${formatEnvValue(updates[key]!)}`)
        written.add(key)
      } else {
        lines.push(line)
        written.add(key)
      }
    }
  }

  for (const [key, value] of Object.entries(merged)) {
    if (!written.has(key)) {
      lines.push(`${key}=${formatEnvValue(value)}`)
    }
  }

  const body = lines.join("\n")
  return body.endsWith("\n") || body.length === 0 ? body : `${body}\n`
}

/**
 * Formats env value.
 */
function formatEnvValue(value: string): string {
  if (/[\s#"']/.test(value)) {
    return `"${value.replace(/"/g, '\\"')}"`
  }
  return value
}

/**
 * Upserts environment variables into the target project's .env file.
 */
export function upsertEnvVars(
  targetDir: string,
  updates: Record<string, string>,
): string {
  const envPath = resolveEnvPath(targetDir)
  const existing = readEnvFile(envPath)
  const original = existsSync(envPath) ? readFileSync(envPath, "utf8") : undefined
  const serialized = serializeEnv(existing, updates, original)
  writeFileSync(envPath, serialized, "utf8")
  return envPath
}
