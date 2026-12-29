import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, relative, resolve, sep } from "node:path"

import { type ServiceId, ServiceIdSchema } from "../../config/schema.js"
import { logger } from "../../ui/logger.js"
import { writeBoilerplate } from "../ast.js"
import { resolveEnvHome, writeEnvFiles } from "../env-targets.js"
import { installPackages, type PackageManager } from "../installer.js"
import { runProcess } from "../next-app.js"
import { type ProvisionedService, stageServices } from "../stage.js"
import {
  buildStartupChecksSource,
  buildStartupPlatformsSource,
  mergeStartupPlatforms,
  parseStartupPlatformsSource,
} from "../startup-checks.js"
import { readPackageManifest } from "../workspace.js"
import { APP_CONFIG_FILES, type ExpoAppProject, METRO_CONFIG_FILES } from "./discover.js"
import { wrapDefaultExport } from "./entry.js"
import {
  buildClientChecksSource,
  buildPlatformLabSource,
  buildProvidersSource,
  type ClientModule,
  clientModuleFor,
  PUBLIC_KEYS,
  serverPackagesFor,
} from "./sources.js"

/**
 * Options for writing provisioned services into one Expo app.
 */
export interface ExpoInjectOptions {
  scanRoot: string
  packageManager?: PackageManager
  testHarness: boolean
  run?: (command: string, args: string[], cwd: string) => Promise<void>
  install?: typeof installPackages
}

/**
 * Writes env files, server helpers, client modules, config plugins, and startup
 * checks for every provisioned service into one Expo or React Native app.
 *
 * @returns Per-service errors; services not listed were injected.
 */
export async function injectExpoApp(
  app: ExpoAppProject,
  services: ProvisionedService[],
  options: ExpoInjectOptions,
): Promise<Partial<Record<ServiceId, string>>> {
  const staged = await stageServices(services)
  const injected = services.filter((service) => !staged.failures[service.id])
  const ids = injected.map((service) => service.id)

  const env = toExpoEnv(staged.env)
  writeEnvFiles(resolveEnvHome(app.rootDir, options.scanRoot), env)

  const serverRoot = existsSync(join(app.rootDir, "server", "src"))
    ? join(app.rootDir, "server", "src", "bootstrap")
    : join(app.rootDir, "server", "bootstrap")
  writeServerFiles(app.rootDir, serverRoot, staged.files, ids)

  const failures = { ...staged.failures }
  if (app.framework === "expo") {
    Object.assign(failures, await wireClient(app, injected, Object.keys(env), options))
  } else {
    logger.warn(
      `${app.relativeRoot} is bare React Native, which cannot load EXPO_PUBLIC_ values. Only env files and `
      + "server helpers were written. Run `npx install-expo-modules@latest`, then run bootstrap-cli again.",
    )
  }
  Object.assign(failures, await installServerPackages(app, injected, options))
  return failures
}

/**
 * Installs client SDKs first, then writes the modules that import them, so a
 * failed install never leaves the app importing missing packages.
 */
async function wireClient(
  app: ExpoAppProject,
  injected: ProvisionedService[],
  keys: string[],
  options: ExpoInjectOptions,
): Promise<Partial<Record<ServiceId, string>>> {
  const libDir = existsSync(join(app.rootDir, "src", "lib")) || app.routerDir === "src/app"
    ? "src/lib/bootstrap"
    : "lib/bootstrap"
  const wanted: Array<{ id: ServiceId, module: ClientModule }> = []
  for (const service of injected) {
    const module = clientModuleFor(service.id, app.dependencies, service.config)
    if (!module) {
      continue
    }
    const ours = Object.keys(module.files).some((file) => existsSync(join(app.rootDir, libDir, file)))
    if (!ours && module.integratedBy.some((name) => app.dependencies[name])) {
      logger.info(`${app.relativeRoot} already uses ${service.adapter.name}; only env values were updated`)
      continue
    }
    wanted.push({ id: service.id, module })
  }

  const error = await installClientPackages(app, wanted.flatMap(({ module }) => module.packages), options)
  const failures: Partial<Record<ServiceId, string>> = {}
  const ready = wanted.filter(({ id, module }) => {
    if (error && module.packages.some((name) => !app.dependencies[name])) {
      failures[id] = error
      return false
    }
    return true
  })
  for (const { module } of ready) {
    for (const [file, contents] of Object.entries(module.files)) {
      writeBoilerplate(app.rootDir, join(libDir, file), contents)
    }
  }

  writeClientChecks(app.rootDir, libDir, keys)
  if (options.testHarness) {
    writePlatformLab(app)
  }
  wireEntry(app, libDir)
  const plugins = ready.flatMap(({ module }) => module.plugins)
  addConfigPlugins(app.rootDir, plugins)
  if (plugins.includes("@sentry/react-native")) {
    configureSentryMetro(app.rootDir)
  }
  return failures
}

/**
 * Renames Next.js public variables to Expo's prefix. Other names stay private
 * because Metro only inlines EXPO_PUBLIC_ variables.
 */
export function toExpoEnv(env: Record<string, string>): Record<string, string> {
  const result = Object.fromEntries(
    Object.entries(env).map(([key, value]) => [key.replace(/^NEXT_PUBLIC_/, "EXPO_PUBLIC_"), value]),
  )
  if (result.BETTER_AUTH_URL) {
    result.EXPO_PUBLIC_BETTER_AUTH_URL = result.BETTER_AUTH_URL
  }
  return result
}

function toServerSource(file: string, contents: string): string {
  const source = contents.replaceAll("NEXT_PUBLIC_", "EXPO_PUBLIC_")
  if (file !== "lib/auth.ts") {
    return source
  }
  if (!source.includes("import { betterAuth }") || !source.includes("  appName:")) {
    logger.warn("Add the expo() plugin from @better-auth/expo to the generated server auth.ts")
    return source
  }
  return source
    .replace("import { betterAuth }", "import { expo } from \"@better-auth/expo\"\nimport { betterAuth }")
    .replace("  appName:", "  plugins: [expo()],\n  appName:")
}

function isServerFile(file: string, contents: string): boolean {
  if (file.startsWith("config/")) {
    return true
  }
  return file.startsWith("lib/")
    && file !== "lib/algolia.ts"
    && !file.startsWith("lib/supabase/")
    && !/from ["'](next|next\/[^"']+|@logtail\/next)["']/.test(contents)
}

function writeServerFiles(
  appDir: string,
  serverRoot: string,
  files: Record<string, string>,
  ids: ServiceId[],
): void {
  const serverDir = relative(appDir, serverRoot)
  for (const [file, contents] of Object.entries(files)) {
    if (!isServerFile(file, contents)) {
      continue
    }
    const target = join(serverDir, file.replace(/^lib\//, ""))
    writeBoilerplate(appDir, target, toServerSource(file, contents))
  }

  const platformsPath = join(serverDir, "startup-platforms.ts")
  const existing = existsSync(join(appDir, platformsPath))
    ? parseStartupPlatformsSource(readFileSync(join(appDir, platformsPath), "utf8"))
    : []
  const platforms = mergeStartupPlatforms(existing, ids)
  if (platforms.length === 0) {
    return
  }
  writeBoilerplate(appDir, platformsPath, buildStartupPlatformsSource(platforms), true)
  writeBoilerplate(
    appDir,
    join(serverDir, "startup-checks.ts"),
    toServerSource("lib/startup-checks.ts", buildStartupChecksSource()),
    true,
  )
  logger.info(
    `Server helpers are in ${serverDir.split(sep).join("/")}. Import them only from server code, `
    + "and call runStartupChecks() when your server boots.",
  )
}

function writeClientChecks(appDir: string, libDir: string, keys: string[]): void {
  const path = join(libDir, "startup-checks.ts")
  const existing = existsSync(join(appDir, path))
    ? [...readFileSync(join(appDir, path), "utf8").matchAll(/\["(EXPO_PUBLIC_\w+)"/g)]
      .map((match) => match[1] ?? "")
    : []
  const publicKeys = [...new Set([...existing, ...keys.filter((key) => key.startsWith("EXPO_PUBLIC_"))])]
  if (publicKeys.length > 0) {
    writeBoilerplate(appDir, path, buildClientChecksSource(publicKeys.sort()), true)
  }
}

function writePlatformLab(app: ExpoAppProject): void {
  const source = buildPlatformLabSource(
    ServiceIdSchema.options.map((id) => ({ id, keys: PUBLIC_KEYS[id] })),
  )
  if (app.routerDir) {
    writeBoilerplate(app.rootDir, `${app.routerDir}/platform-lab.tsx`, source, true)
    return
  }
  writeBoilerplate(app.rootDir, "components/PlatformLab.tsx", source, true)
  logger.info("Render components/PlatformLab from a screen to use the platform lab")
}

function wireEntry(app: ExpoAppProject, libDir: string): void {
  const directory = join(app.rootDir, libDir)
  const modules = new Set(existsSync(directory) ? readdirSync(directory) : [])
  if (modules.size === 0) {
    return
  }
  writeBoilerplate(app.rootDir, join(libDir, "providers.tsx"), buildProvidersSource(modules), true)

  let entry = app.entryFile
  if (!entry && app.routerDir) {
    entry = `${app.routerDir}/_layout.tsx`
    writeBoilerplate(
      app.rootDir,
      entry,
      `import { Stack } from "expo-router"

export default function RootLayout() {
  return <Stack />
}
`,
    )
  }
  const manual = `wrap your root component with withBootstrap from ${libDir}/providers`
  if (!entry) {
    logger.warn(`No app entry found in ${app.relativeRoot}; ${manual}`)
    return
  }
  const path = join(app.rootDir, entry)
  const specifier = relative(dirname(path), join(directory, "providers")).split(sep).join("/")
  const source = readFileSync(path, "utf8")
  const next = wrapDefaultExport(source, specifier.startsWith(".") ? specifier : `./${specifier}`)
  if (next === undefined) {
    logger.warn(`Could not safely edit ${entry}; ${manual}`)
    return
  }
  if (next !== source) {
    writeFileSync(path, next, "utf8")
    logger.success(`Wrapped the root component in ${entry}`)
  }
}

interface AppJson {
  expo?: { plugins?: Array<string | unknown[]> }
}

const PLUGIN_OPTIONS: Record<string, object> = {
  "@stripe/stripe-react-native": { enableGooglePay: false },
}

function readAppJson(path: string): AppJson | undefined {
  if (!existsSync(path)) {
    return undefined
  }
  try {
    return JSON.parse(readFileSync(path, "utf8")) as AppJson
  } catch {
    logger.warn(`${path} is not valid JSON, so it was left unchanged`)
    return undefined
  }
}

/**
 * A dynamic config replaces app.json unless it takes `config` or imports the file.
 */
function ignoresAppJson(appDir: string): boolean {
  return APP_CONFIG_FILES.some((name) => {
    const path = join(appDir, name)
    return existsSync(path) && !/\(\s*\{\s*config\b|app\.json/.test(readFileSync(path, "utf8"))
  })
}

function addConfigPlugins(appDir: string, plugins: string[]): void {
  if (plugins.length === 0) {
    return
  }
  const path = join(appDir, "app.json")
  const parsed = readAppJson(path)
  if (!parsed?.expo || ignoresAppJson(appDir)) {
    logger.warn(`Add these config plugins to your app config: ${[...new Set(plugins)].join(", ")}`)
    return
  }
  const current = parsed.expo.plugins ?? []
  const names = new Set(current.map((plugin) => (Array.isArray(plugin) ? plugin[0] : plugin)))
  const missing = [...new Set(plugins)].filter((plugin) => !names.has(plugin))
  const withOptions = (plugin: string | unknown[]): string | unknown[] =>
    typeof plugin === "string" && PLUGIN_OPTIONS[plugin] ? [plugin, PLUGIN_OPTIONS[plugin]] : plugin
  const next = [...current, ...missing].map(withOptions)
  if (JSON.stringify(next) === JSON.stringify(current)) {
    return
  }
  parsed.expo.plugins = next
  writeFileSync(path, `${JSON.stringify(parsed, null, 2)}\n`, "utf8")
  logger.success(`Updated app.json plugins: ${[...new Set(plugins)].join(", ")}`)
}

function configureSentryMetro(appDir: string): void {
  const path = join(appDir, "metro.config.js")
  const other = METRO_CONFIG_FILES.find((name) => name !== "metro.config.js" && existsSync(join(appDir, name)))
  if (!existsSync(path) && other) {
    logger.warn(`${other} left as is. Use getSentryExpoConfig for Sentry source maps.`)
    return
  }
  if (!existsSync(path)) {
    mkdirSync(appDir, { recursive: true })
    writeFileSync(path, `const { getSentryExpoConfig } = require("@sentry/react-native/metro")

module.exports = getSentryExpoConfig(__dirname)
`, "utf8")
    logger.success("Wrote metro.config.js")
    return
  }
  const source = readFileSync(path, "utf8")
  if (source.includes("@sentry/react-native/metro")) {
    return
  }
  const plainImport = /const\s*\{\s*getDefaultConfig\s*\}\s*=\s*require\(["']expo\/metro-config["']\)/
  const plainCall = /getDefaultConfig\(__dirname\)/g
  if (!plainImport.test(source) || (source.match(plainCall)?.length ?? 0) !== 1) {
    logger.warn("Customised metro.config.js left as is. Use getSentryExpoConfig for Sentry source maps.")
    return
  }
  writeFileSync(
    path,
    source
      .replace(plainImport, "const { getSentryExpoConfig } = require(\"@sentry/react-native/metro\")")
      .replace(plainCall, "getSentryExpoConfig(__dirname)"),
    "utf8",
  )
  logger.success("Updated metro.config.js for Sentry")
}

/**
 * The app's own Expo CLI. Going through npx would export the user's npm settings
 * to the install that Expo starts.
 */
function findExpoBinary(appDir: string, scanRoot: string): string | undefined {
  const stop = resolve(scanRoot)
  let dir = resolve(appDir)
  while (true) {
    const candidate = join(dir, "node_modules", ".bin", "expo")
    if (existsSync(candidate)) {
      return candidate
    }
    if (dir === stop || dirname(dir) === dir) {
      return undefined
    }
    dir = dirname(dir)
  }
}

async function installClientPackages(
  app: ExpoAppProject,
  packages: string[],
  options: ExpoInjectOptions,
): Promise<string | undefined> {
  const missing = [...new Set(packages)].filter((name) => !app.dependencies[name])
  if (missing.length === 0) {
    return undefined
  }
  try {
    const local = findExpoBinary(app.rootDir, options.scanRoot)
    await (options.run ?? runProcess)(
      local ?? "npx",
      local ? ["install", ...missing] : ["expo", "install", ...missing],
      app.rootDir,
    )
    return undefined
  } catch (error) {
    const message = `Dependency install failed in ${app.relativeRoot}: ${errorText(error)}`
    logger.error(message)
    return message
  }
}

async function installServerPackages(
  app: ExpoAppProject,
  services: ProvisionedService[],
  options: ExpoInjectOptions,
): Promise<Partial<Record<ServiceId, string>>> {
  const server = join(app.rootDir, "server")
  const manifest = readPackageManifest(server)
  const target = manifest ? server : app.rootDir
  const present = manifest
    ? { ...manifest.devDependencies, ...manifest.dependencies }
    : app.dependencies
  const needed = services.map((service) => ({
    id: service.id,
    packages: serverPackagesFor(service.id, service.adapter.packages)
      .filter((name) => !present[name.replace(/(?<=.)@.*$/, "")]),
  }))
  const missing = needed.flatMap((service) => service.packages)
  if (missing.length === 0) {
    return {}
  }
  try {
    await (options.install ?? installPackages)(target, missing, options.packageManager)
    return {}
  } catch (error) {
    const message = `Server dependency install failed in ${app.relativeRoot}: ${errorText(error)}`
    logger.error(message)
    return Object.fromEntries(
      needed.filter((service) => service.packages.length > 0).map((service) => [service.id, message]),
    )
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
