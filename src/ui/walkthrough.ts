import type { WalkthroughData } from "../config/schema.js"
import { logger } from "./logger.js"

/**
 * Renders a terminal dashboard of live walkthrough data for each service.
 */
export function renderWalkthrough(
  entries: Array<{ service: string; data: WalkthroughData }>,
): void {
  console.log("")
  logger.info("Post-implementation live walkthrough")
  console.log("")

  for (const entry of entries) {
    console.log(`── ${entry.service} ──────────────────────────────`)
    console.log(`  Resource : ${entry.data.resourceName}`)
    console.log(`  Dashboard: ${entry.data.dashboardUrl}`)
    console.log("  Status   :")
    for (const [key, value] of Object.entries(entry.data.liveStatus)) {
      console.log(`    • ${key}: ${formatStatusValue(value)}`)
    }
    console.log("")
  }
}

/**
 * Formats status value.
 */
function formatStatusValue(value: unknown): string {
  if (value === null || value === undefined) {
    return "n/a"
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value)
  }
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}
