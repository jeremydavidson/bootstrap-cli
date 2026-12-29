import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join, relative, resolve, sep } from "node:path"

import { walkProjectDirectories } from "../workspace.js"

/**
 * Discovered Pulumi project.
 */
export interface PulumiProject {
  rootDir: string
  relativeRoot: string
  name: string
  runtime: string
  stacks: string[]
}

/**
 * Finds every Pulumi project under the scan root.
 */
export function discoverPulumiProjects(scanRoot: string): PulumiProject[] {
  const root = resolve(scanRoot)
  const found: PulumiProject[] = []
  walkProjectDirectories(root, (dir, names) => {
    if (names.has("Pulumi.yaml")) {
      const project = inspectPulumiProject(dir, root)
      if (project) {
        found.push(project)
      }
    }
  })
  return found.sort((a, b) => a.relativeRoot.localeCompare(b.relativeRoot))
}

/**
 * Reads one directory's Pulumi.yaml and the stacks configured beside it.
 */
export function inspectPulumiProject(
  rootDir: string,
  scanRoot = rootDir,
): PulumiProject | undefined {
  const root = resolve(rootDir)
  const file = join(root, "Pulumi.yaml")
  if (!existsSync(file)) {
    return undefined
  }
  const source = readFileSync(file, "utf8")
  const name = source.match(/^name:[ \t]*["']?([\w.-]+)/m)?.[1]
  if (!name) {
    return undefined
  }
  const runtime = source.match(/^runtime:[ \t]*([\w-]+)/m)?.[1]
    ?? source.match(/^runtime:\s*\n[ \t]+name:[ \t]*([\w-]+)/m)?.[1]
    ?? "unknown"
  return {
    rootDir: root,
    relativeRoot: relative(resolve(scanRoot), root).split(sep).join("/") || ".",
    name,
    runtime,
    stacks: readdirSync(root)
      .map((entry) => entry.match(/^Pulumi\.(.+)\.yaml$/)?.[1])
      .filter((stack): stack is string => Boolean(stack))
      .sort(),
  }
}

/**
 * One-line description used in logs and multiselect labels.
 */
export function describePulumiProject(project: PulumiProject): string {
  const place = project.relativeRoot === "." ? "target root" : project.relativeRoot
  const stacks = project.stacks.length > 0 ? project.stacks.join(", ") : "no stack files"
  return `${place}: ${project.name} (${project.runtime}; ${stacks})`
}

/**
 * Config keys already present in a stack file, as written there.
 */
export function readStackConfigKeys(project: PulumiProject, stack: string): Set<string> {
  const file = join(project.rootDir, `Pulumi.${stack}.yaml`)
  if (!existsSync(file)) {
    return new Set()
  }
  const keys = readFileSync(file, "utf8").matchAll(/^ {2}([\w.-]+(?::[\w.-]+)?):(?:\s|$)/gm)
  return new Set([...keys].map((match) => match[1] ?? ""))
}

/**
 * Config keys a stack file holds encrypted.
 */
export function readStackSecretKeys(project: PulumiProject, stack: string): Set<string> {
  const file = join(project.rootDir, `Pulumi.${stack}.yaml`)
  if (!existsSync(file)) {
    return new Set()
  }
  const keys = readFileSync(file, "utf8").matchAll(/^ {2}([\w.-]+(?::[\w.-]+)?):[ \t]*\r?\n {4}secure:/gm)
  return new Set([...keys].map((match) => match[1] ?? ""))
}
