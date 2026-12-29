import { spawn } from "node:child_process"

import { logger, maskSecrets } from "../../ui/logger.js"
import { type PulumiProject, readStackConfigKeys } from "./discover.js"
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
  const unknown = options.stacks.filter((stack) => !project.stacks.includes(stack))
  if (unknown.length > 0 || options.stacks.length === 0) {
    throw new Error(
      `${project.relativeRoot} has no stack file for ${unknown.join(", ") || "any selected stack"}. `
      + `Found: ${project.stacks.join(", ") || "none"}.`,
    )
  }

  const run = options.run ?? runPulumi
  for (const stack of options.stacks) {
    const present = readStackConfigKeys(project, stack)
    const kept: string[] = []
    let written = 0
    for (const value of values) {
      const key = `${project.name}:${value.key}`
      if (!options.overwrite && (present.has(key) || present.has(value.key))) {
        kept.push(value.key)
        continue
      }
      await run(
        [
          "config",
          "set",
          key,
          value.secret ? "--secret" : "--plaintext",
          "--stack",
          stack,
          "--non-interactive",
        ],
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

  if (project.runtime !== "nodejs") {
    logger.info(`${project.name} uses the ${project.runtime} runtime; read the new config keys in your program`)
    return
  }
  const helper = writeProgramHelper(project.rootDir, values)
  logger.info(`Spread bootstrapEnvironment() from ${helper} into your function or container environment`)
}
