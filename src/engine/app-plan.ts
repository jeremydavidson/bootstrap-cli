import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, relative, resolve, sep } from "node:path"

import type { BootstrapConfig } from "../config/schema.js"
import { discoverExpoApps, type ExpoAppProject, inspectExpoApp } from "./expo/discover.js"
import {
  discoverNextApps,
  type NextAppProject,
  resolveNextInjectionPlan,
  shouldScanTree,
} from "./next-app.js"
import { discoverPulumiProjects, inspectPulumiProject, type PulumiProject } from "./pulumi/discover.js"

/**
 * Apps a run writes into.
 */
export interface AppPlan {
  apps: NextAppProject[]
  nextRoots: string[]
  expoApps: ExpoAppProject[]
}

/**
 * Next.js and Expo apps found under one directory.
 */
export interface DetectedApps {
  next: NextAppProject[]
  expo: ExpoAppProject[]
  pulumi: PulumiProject[]
}

/**
 * Finds every Next.js, Expo, React Native, and Pulumi project under a project or workspace root.
 */
export function detectApps(scanRoot: string): DetectedApps {
  const root = resolve(scanRoot)
  if (!existsSync(root)) {
    return { next: [], expo: [], pulumi: [] }
  }
  const pulumi = root === homedir() || dirname(root) === root ? [] : discoverPulumiProjects(root)
  if (!shouldScanTree(root) && !existsSync(join(root, "Pulumi.yaml"))) {
    return { next: [], expo: [], pulumi }
  }
  return { next: discoverNextApps(root), expo: discoverExpoApps(root), pulumi }
}

/**
 * Decides which apps receive integrations from explicit paths or unambiguous detection.
 *
 * @param scanRoot - Target directory.
 * @param options - App paths from config or CLI flags.
 */
export function resolveAppPlan(
  scanRoot: string,
  options: Pick<BootstrapConfig["options"], "nextApps" | "expoApps" | "pulumiProjects">,
): AppPlan {
  const root = resolve(scanRoot)
  const detected = detectApps(root)
  const nextPaths = options.nextApps ?? []
  const expoPaths = options.expoApps ?? []

  const infraOnly = Boolean(options.pulumiProjects?.length) && !options.nextApps?.length
    && !options.expoApps?.length
  if (infraOnly || (options.nextApps?.length === 0 && options.expoApps?.length === 0)) {
    return { apps: [], nextRoots: [], expoApps: [] }
  }

  if (nextPaths.length === 0 && expoPaths.length === 0) {
    if (detected.expo.length === 0) {
      const plan = resolveNextInjectionPlan(root, undefined)
      return { apps: plan.apps, nextRoots: plan.roots, expoApps: [] }
    }
    if (detected.expo.length === 1 && detected.next.length === 0) {
      return { apps: [], nextRoots: [], expoApps: detected.expo }
    }
    const found = [
      ...detected.next.map((app) => `${app.relativeRoot} (Next.js)`),
      ...detected.expo.map((app) => `${app.relativeRoot} (Expo)`),
    ]
    throw new Error(
      `Found ${found.length} apps: ${found.join(", ")}. Pass --next-app or --expo-app for each app to `
      + "configure, or run without --config to choose interactively.",
    )
  }

  const nothingDetected = detected.next.length === 0 && detected.expo.length === 0
  const expoApps = expoPaths.map((value) => {
    const wanted = resolve(root, value)
    const match = detected.expo.find((app) => app.rootDir === wanted)
    if (match) {
      return match
    }
    if (isExistingInside(root, wanted)) {
      const app = inspectExpoApp(wanted, root)
      if (nothingDetected || app.dependencies.expo || app.dependencies["react-native"]) {
        return app
      }
    }
    throw new Error(
      `Could not find Expo app(s) ${value}. `
      + `Found: ${detected.expo.map((app) => app.relativeRoot).join(", ") || "none"}.`,
    )
  })

  if (nextPaths.length === 0) {
    return { apps: [], nextRoots: [], expoApps }
  }
  const forced = nextPaths.map((value) => resolve(root, value))
  if (nothingDetected && forced.every((path) => isExistingInside(root, path))) {
    return { apps: [], nextRoots: forced, expoApps }
  }
  const plan = resolveNextInjectionPlan(root, nextPaths)
  return { apps: plan.apps, nextRoots: plan.roots, expoApps }
}

/**
 * Resolves configured Pulumi project paths.
 */
export function resolvePulumiProjects(scanRoot: string, paths: string[] = []): PulumiProject[] {
  const root = resolve(scanRoot)
  return paths.map((value) => {
    const wanted = resolve(root, value)
    if (!isExistingInside(root, wanted)) {
      throw new Error(`Pulumi project ${value} must be a directory inside ${root}`)
    }
    const project = inspectPulumiProject(wanted, root)
    if (!project) {
      throw new Error(`No Pulumi.yaml in ${value}`)
    }
    return project
  })
}

function isExistingInside(root: string, path: string): boolean {
  const rel = relative(root, path)
  return existsSync(path) && rel !== ".." && !rel.startsWith(`..${sep}`)
}
