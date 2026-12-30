import { spawn } from "node:child_process"

import { logger, maskSecrets } from "../../ui/logger.js"
import { type PulumiProject, readStackConfigKeys, readStackSecretKeys } from "./discover.js"
import { writeProgramHelper } from "./program.js"
import type { PulumiValue } from "./values.js"

/**
 * Runs `pulumi` with a value on stdin, so it never appears in the process list.
 */
export type PulumiRunner = (args: string[], cwd: string, input: string) => Promise<void>

/**
 * Stacks and overwrite policy for one Pulumi project.
 */
export interface PulumiConfigureOptions {
  stacks: string[]
  overwrite: boolean
  run?: PulumiRunner
}

/**
 * Invokes the Pulumi CLI, rejecting with its stderr when it fails.
 */
export const runPulumi: PulumiRunner = (args, cwd, input) =>
  new Promise((resolve, reject) => {
    const child = spawn("pulumi", args, { cwd, stdio: ["pipe", "ignore", "pipe"] })
    let stderr = ""
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    child.on("error", (error) => {
      reject(new Error(`Could not run pulumi (${error.message}). Install the Pulumi CLI.`))
    })
    child.on("close", (code) => {
      if (code === 0) {
        resolve()
        return
      }
      reject(new Error(maskSecrets(stderr.trim()) || `pulumi exited with code ${code}`))
    })
    child.stdin.on("error", () => undefined)
    child.stdin.end(input)
  })

/**
 * Fails when a selected stack has no stack file in the project.
 *
 * @throws Naming the missing and available stacks.
 */
export function assertPulumiStacks(project: PulumiProject, stacks: string[]): void {
  const unknown = stacks.filter((stack) => !project.stacks.includes(stack))
  if (unknown.length > 0 || stacks.length === 0) {
    throw new Error(
      `${project.relativeRoot} has no stack file for ${unknown.join(", ") || "any selected stack"}. `
      + `Found: ${project.stacks.join(", ") || "none"}.`,
    )
  }
}

/**
 * Sets provisioned values in each stack's config through the Pulumi CLI, so
 * secrets are encrypted by the stack's own provider, then writes the helper that
 * reads them. Existing keys are kept unless overwrite is set.
 *
 * @throws When a stack is unknown or the Pulumi CLI rejects a value.
 */
export async function configurePulumiProject(
  project: PulumiProject,
  values: PulumiValue[],
  options: PulumiConfigureOptions,
): Promise<void> {
  if (values.length === 0) {
    return
  }
  assertPulumiStacks(project, options.stacks)

  const run = options.run ?? runPulumi
  const failed: string[] = []
  for (const stack of options.stacks) {
    try {
      await configureStack(project, stack, values, options.overwrite, run)
    } catch (error) {
      failed.push(`stack ${stack}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  if (project.runtime !== "nodejs") {
    logger.info(`${project.name} uses the ${project.runtime} runtime; read the new config keys in your program`)
  } else {
    const encrypted = new Set(project.stacks.flatMap((stack) => [...readStackSecretKeys(project, stack)]))
    const helper = writeProgramHelper(project.rootDir, values.map((value) => ({
      ...value,
      secret: value.secret || encrypted.has(`${project.name}:${value.key}`) || encrypted.has(value.key),
    })))
    logger.info(`Spread bootstrapEnvironment() from ${helper} into your function or container environment`)
  }
  if (failed.length > 0) {
    throw new Error(failed.join("; "))
  }
}

async function configureStack(
  project: PulumiProject,
  stack: string,
  values: PulumiValue[],
  overwrite: boolean,
  run: PulumiRunner,
): Promise<void> {
  const present = readStackConfigKeys(project, stack)
  const kept: string[] = []
  let written = 0
  for (const value of values) {
    const key = `${project.name}:${value.key}`
    if (!overwrite && (present.has(key) || present.has(value.key))) {
      kept.push(value.key)
      continue
    }
    await run(
      ["config", "set", key, value.secret ? "--secret" : "--plaintext", "--stack", stack, "--non-interactive"],
      project.rootDir,
      value.value,
    )
    written += 1
  }
  logger.success(`Set ${written} config value(s) on stack ${stack} of ${project.name}`)
  if (kept.length > 0) {
    logger.info(`Kept existing ${stack} config: ${kept.join(", ")} (use --pulumi-overwrite to replace)`)
  }
}
