import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join, relative, resolve, sep } from "node:path"

import { parse } from "yaml"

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

function readStackConfig(project: PulumiProject, stack: string): Array<[string, unknown]> {
  const file = join(project.rootDir, `Pulumi.${stack}.yaml`)
  if (!existsSync(file)) {
    return []
  }
  const parsed = parse(readFileSync(file, "utf8")) as { config?: Record<string, unknown> } | null
  return Object.entries(parsed?.config ?? {})
}

/**
 * Config keys already present in a stack file, as written there.
 *
 * @throws When the stack file is not valid YAML.
 */
export function readStackConfigKeys(project: PulumiProject, stack: string): Set<string> {
  return new Set(readStackConfig(project, stack).map(([key]) => key))
}

/**
 * Config keys a stack file holds encrypted, including structured values with a
 * secret anywhere inside.
 *
 * @throws When the stack file is not valid YAML.
 */
export function readStackSecretKeys(project: PulumiProject, stack: string): Set<string> {
  return new Set(
    readStackConfig(project, stack)
      .filter(([, value]) => JSON.stringify(value)?.includes("\"secure\":"))
      .map(([key]) => key),
  )
}
