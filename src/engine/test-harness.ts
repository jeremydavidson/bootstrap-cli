import { join } from "node:path"

import { writeBoilerplate } from "./ast.js"
import { resolveNextRouterLayout } from "./next-app.js"
import {
  buildTestHarnessApiSource,
  buildTestHarnessIndexSource,
  buildTestHarnessLayoutSource,
  buildTestHarnessPlatformPageSource,
} from "./test-harness-sources.js"

export { HARNESS_PLATFORM_IDS } from "./test-harness-sources.js"

/**
 * Regex matching vendor SDK imports that must not appear in harness pages.
 */
export const HARNESS_FORBIDDEN_IMPORT_RE =
  /from ["'](@sentry\/nextjs|@sentry\/[^"']+|posthog-js|posthog-node|@logtail\/next|@getbrevo\/brevo|resend|twilio|telnyx|@libsql\/client|@aws-sdk\/[^"']+|@vercel\/otel|@opentelemetry\/[^"']+|@clerk\/[^"']+)["']/

/**
 * Resolves the App Router directory Next.js will serve.
 * Root app/ wins over src/app. Falls back to app/ when neither directory exists yet.
 */
export function resolveHarnessAppDir(targetDir: string): string {
  return resolveNextRouterLayout(targetDir).appDir ?? "app"
}

/**
 * Relative paths written by the platform test harness injector.
 */
export function harnessRelativePaths(appDir: string): string[] {
  return [
    join(appDir, "platform-lab/layout.tsx"),
    join(appDir, "platform-lab/page.tsx"),
    join(appDir, "platform-lab/[platform]/page.tsx"),
    join(appDir, "api/platform-lab/route.ts"),
  ]
}

/**
 * Combined generated source used by tests to assert zero vendor SDK imports.
 */
export function buildAllTestHarnessSources(): string {
  return [
    buildTestHarnessLayoutSource(),
    buildTestHarnessIndexSource(),
    buildTestHarnessPlatformPageSource(),
    buildTestHarnessApiSource(),
  ].join("\n")
}

/**
 * Writes self-contained platform lab pages and a fetch-only Route Handler.
 */
export async function injectTestHarness(targetDir: string): Promise<void> {
  const appDir = resolveHarnessAppDir(targetDir)
  const files: Array<{ path: string; source: string }> = [
    {
      path: join(appDir, "platform-lab/layout.tsx"),
      source: buildTestHarnessLayoutSource(),
    },
    {
      path: join(appDir, "platform-lab/page.tsx"),
      source: buildTestHarnessIndexSource(),
    },
    {
      path: join(appDir, "platform-lab/[platform]/page.tsx"),
      source: buildTestHarnessPlatformPageSource(),
    },
    {
      path: join(appDir, "api/platform-lab/route.ts"),
      source: buildTestHarnessApiSource(),
    },
  ]

  for (const file of files) {
    writeBoilerplate(targetDir, file.path, file.source, true)
  }
}
