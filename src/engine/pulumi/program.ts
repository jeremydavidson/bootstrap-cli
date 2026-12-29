import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

import { writeBoilerplate } from "../ast.js"
import type { PulumiValue } from "./values.js"

interface Entry {
  env: string
  key: string
  secret: boolean
}

/**
 * Writes a module that turns the stack config back into environment variables.
 * Entries from earlier runs are kept.
 *
 * @returns Path of the module relative to the Pulumi project.
 */
export function writeProgramHelper(projectDir: string, values: PulumiValue[]): string {
  const path = existsSync(join(projectDir, "src")) ? "src/bootstrap-config.ts" : "bootstrap-config.ts"
  const full = join(projectDir, path)
  const entries = new Map<string, Entry>()
  if (existsSync(full)) {
    const rows = readFileSync(full, "utf8").matchAll(/\["(\w+)", "(\w+)", (true|false)\]/g)
    for (const [, env = "", key = "", secret] of rows) {
      entries.set(env, { env, key, secret: secret === "true" })
    }
  }
  for (const value of values) {
    for (const env of value.envNames) {
      entries.set(env, { env, key: value.key, secret: value.secret })
    }
  }
  writeBoilerplate(
    projectDir,
    path,
    buildProgramSource([...entries.values()].sort((a, b) => a.env.localeCompare(b.env))),
    true,
  )
  return path
}

function buildProgramSource(entries: Entry[]): string {
  const rows = entries
    .map((entry) => `  ["${entry.env}", "${entry.key}", ${entry.secret}],`)
    .join("\n")
  return `import * as pulumi from "@pulumi/pulumi"

const config = new pulumi.Config()

const entries: Array<[string, string, boolean]> = [
${rows}
]

/**
 * Environment for server compute such as a Lambda function. Secrets stay secret.
 * Unset keys are left out.
 */
export function bootstrapEnvironment(): Record<string, pulumi.Input<string>> {
  const variables: Record<string, pulumi.Input<string>> = {}
  for (const [name, key, secret] of entries) {
    const value = secret ? config.getSecret(key) : config.get(key)
    if (value !== undefined) {
      variables[name] = value
    }
  }
  return variables
}

/**
 * Plain public values for a web build, filtered by NEXT_PUBLIC_ or EXPO_PUBLIC_.
 */
export function bootstrapPublicEnvironment(
  prefix: "NEXT_PUBLIC_" | "EXPO_PUBLIC_",
): Record<string, string> {
  const variables: Record<string, string> = {}
  for (const [name, key, secret] of entries) {
    const publicName = name.replace(/^(NEXT_PUBLIC_|EXPO_PUBLIC_)/, prefix)
    const value = secret || !/^(NEXT_PUBLIC_|EXPO_PUBLIC_)/.test(name) ? undefined : config.get(key)
    if (value !== undefined) {
      variables[publicName] = value
    }
  }
  return variables
}
`
}
