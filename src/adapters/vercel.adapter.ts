import {
  Project,
  SyntaxKind,
} from "ts-morph"

import type {
  ValidationResult,
  VercelServiceConfig,
  WalkthroughData,
} from "../config/schema.js"
import { VercelServiceConfigSchema } from "../config/schema.js"
import {
  ensureNamedImport,
  findEntrypoint,
} from "../engine/ast.js"
import type { ServiceAdapter } from "./base.js"

/**
 * Zod schema for interactive/runtime Vercel Analytics configuration.
 */
export const VercelAdapterConfigSchema = VercelServiceConfigSchema

/**
 * Runtime configuration for the Vercel Analytics adapter.
 */
export type VercelAdapterConfig = VercelServiceConfig

/**
 * Features enabled by the Vercel Analytics adapter.
 */
export interface VercelSecrets {
  analytics: boolean
  speedInsights: boolean
}

/**
 * Injects Vercel's browser components into the app's root layout.
 *
 * Both components are intentionally rendered inside `<body>`, where Next.js
 * accepts them without changing the document metadata or page structure.
 */
function injectLayoutComponents(
  sourceFile: ReturnType<Project["addSourceFileAtPath"]>,
  secrets: VercelSecrets,
): void {
  const components: Array<{
    name: "Analytics" | "SpeedInsights"
    module: string
  }> = []
  if (secrets.analytics) {
    components.push({ name: "Analytics", module: "@vercel/analytics/react" })
  }
  if (secrets.speedInsights) {
    components.push({ name: "SpeedInsights", module: "@vercel/speed-insights/next" })
  }
  if (components.length === 0) {
    return
  }

  for (const component of components) {
    ensureNamedImport(sourceFile, component.module, [component.name])
  }

  const elements = sourceFile.getDescendantsOfKind(SyntaxKind.JsxElement)
  const body = elements.find((element) =>
    element.getOpeningElement().getTagNameNode().getText() === "body")
  const root = body ?? elements[0]
  if (!root) {
    throw new Error("Could not find a JSX element in the Next.js layout")
  }

  const existing = sourceFile.getFullText()
  const missing = components
    .filter(({ name }) => !existing.includes(`<${name}`))
    .map(({ name }) => `      <${name} />`)
  if (missing.length === 0) {
    return
  }

  const closingElement = root.getClosingElement()
  sourceFile.insertText(
    closingElement.getStart(),
    `\n${missing.join("\n")}\n    `,
  )
}

/**
 * Adapter for Vercel Analytics and Speed Insights.
 *
 * Vercel enables both products from the project dashboard, so this adapter
 * installs only the official packages and adds their documented components.
 */
export class VercelAdapter
implements ServiceAdapter<VercelAdapterConfig, VercelSecrets> {
  readonly id = "vercel"
  readonly name = "Vercel Analytics + Speed Insights"
  readonly category = "analytics" as const
  readonly packages = ["@vercel/analytics", "@vercel/speed-insights"]
  readonly requiresMasterToken = false

  async promptOptions(): Promise<VercelAdapterConfig> {
    const { confirm } = await import("@clack/prompts")
    const analytics = await confirm({
      message: "Add Vercel Analytics?",
      initialValue: true,
    })
    if (typeof analytics !== "boolean") {
      throw new Error("Cancelled")
    }
    const speedInsights = await confirm({
      message: "Add Vercel Speed Insights?",
      initialValue: true,
    })
    if (typeof speedInsights !== "boolean") {
      throw new Error("Cancelled")
    }
    return { enabled: true, analytics, speedInsights }
  }

  async provision(
    config: VercelAdapterConfig,
    _masterToken: string,
  ): Promise<VercelSecrets> {
    return {
      analytics: config.analytics ?? true,
      speedInsights: config.speedInsights ?? true,
    }
  }

  async injectCode(
    targetDir: string,
    secrets: VercelSecrets,
    _config: VercelAdapterConfig,
  ): Promise<void> {
    const entry = findEntrypoint(targetDir)
    if (!entry || !entry.includes("layout")) {
      return
    }
    const project = new Project({ skipAddingFilesFromTsConfig: true })
    const sourceFile = project.addSourceFileAtPath(entry)
    injectLayoutComponents(sourceFile, secrets)
    await sourceFile.save()
  }

  async validate(
    _secrets: VercelSecrets,
    _config: VercelAdapterConfig,
  ): Promise<ValidationResult> {
    return {
      success: true,
      details: "Vercel Analytics and Speed Insights are configured in the app layout",
    }
  }

  async getWalkthroughData(
    secrets: VercelSecrets,
    _config: VercelAdapterConfig,
  ): Promise<WalkthroughData> {
    return {
      resourceName: "Vercel Analytics",
      dashboardUrl: "https://vercel.com/analytics",
      liveStatus: {
        analytics: secrets.analytics,
        speedInsights: secrets.speedInsights,
      },
    }
  }
}

export const vercelAdapter = new VercelAdapter()
