import { existsSync, readFileSync } from "node:fs"
import { join, relative, resolve, sep } from "node:path"

import { type PackageManifest, readPackageManifest, walkProjectDirectories } from "../workspace.js"

/**
 * Dynamic Expo config file names.
 */
export const APP_CONFIG_FILES: readonly string[] = ["app.config.ts", "app.config.js", "app.config.mjs", "app.config.cjs"]

const ENTRY_CANDIDATES = [
  "app/_layout.tsx",
  "app/_layout.jsx",
  "app/_layout.js",
  "src/app/_layout.tsx",
  "src/app/_layout.jsx",
  "src/app/_layout.js",
  "App.tsx",
  "App.jsx",
  "App.js",
  "src/App.tsx",
  "src/App.jsx",
  "src/App.js",
]

/**
 * Metro config file names.
 */
export const METRO_CONFIG_FILES: readonly string[] = ["metro.config.js", "metro.config.cjs", "metro.config.ts"]

/**
 * Discovered Expo or bare React Native application.
 */
export interface ExpoAppProject {
  rootDir: string
  relativeRoot: string
  packageName?: string
  framework: "expo" | "react-native"
  routerDir?: "app" | "src/app"
  entryFile?: string
  dependencies: Record<string, string>
}

/**
 * Finds every Expo and React Native app under the scan root.
 */
export function discoverExpoApps(scanRoot: string): ExpoAppProject[] {
  const root = resolve(scanRoot)
  const found: ExpoAppProject[] = []
  walkProjectDirectories(root, (dir, names) => {
    const manifest = readPackageManifest(dir)
    if (manifest && isExpoApp(dir, names, manifest)) {
      found.push(inspectExpoApp(dir, root))
    }
  })
  return found.sort((a, b) => a.relativeRoot.localeCompare(b.relativeRoot))
}

/**
 * Describes one directory as an Expo app, whether or not detection would pick it up.
 */
export function inspectExpoApp(rootDir: string, scanRoot = rootDir): ExpoAppProject {
  const root = resolve(rootDir)
  const manifest = readPackageManifest(root)
  const dependencies = { ...manifest?.devDependencies, ...manifest?.dependencies }
  const usesRouter = Boolean(dependencies["expo-router"])
  const routerDir = !usesRouter
    ? undefined
    : existsSync(join(root, "app")) ? "app" : existsSync(join(root, "src", "app")) ? "src/app" : "app"
  const relativeRoot = relative(resolve(scanRoot), root).split(sep).join("/") || "."
  return {
    rootDir: root,
    relativeRoot,
    packageName: manifest?.name,
    framework: dependencies.expo || !dependencies["react-native"] ? "expo" : "react-native",
    routerDir,
    entryFile: ENTRY_CANDIDATES.find((file) =>
      (!usesRouter || file.includes("_layout")) && existsSync(join(root, file))),
    dependencies,
  }
}

/**
 * One-line description used in logs and multiselect labels.
 */
export function describeExpoApp(app: ExpoAppProject): string {
  const place = app.relativeRoot === "." ? "target root" : app.relativeRoot
  const kind = app.framework === "expo" ? "Expo" : "React Native"
  const version = app.dependencies[app.framework] ?? "version unknown"
  const router = app.routerDir ? `, Expo Router ${app.routerDir}` : ""
  return `${place}: ${kind} ${version}${router}`
}

function isExpoApp(dir: string, names: Set<string>, manifest: PackageManifest): boolean {
  const dependencies = { ...manifest.devDependencies, ...manifest.dependencies }
  if (!dependencies.expo && !dependencies["react-native"]) {
    return false
  }
  if (hasExpoAppJson(dir)) {
    return true
  }
  if (dependencies.next) {
    return false
  }
  return manifest.main === "expo-router/entry"
    || APP_CONFIG_FILES.some((name) => names.has(name))
    || METRO_CONFIG_FILES.some((name) => names.has(name))
    || (names.has("ios") && names.has("android"))
    || ENTRY_CANDIDATES.some((file) => existsSync(join(dir, file)))
}

function hasExpoAppJson(dir: string): boolean {
  try {
    const parsed = JSON.parse(readFileSync(join(dir, "app.json"), "utf8")) as { expo?: unknown }
    return Boolean(parsed.expo)
  } catch {
    return false
  }
}
