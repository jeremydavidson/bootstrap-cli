import type {
  AlgoliaServiceConfig,
  ValidationResult,
  WalkthroughData,
} from "../config/schema.js"
import { AlgoliaServiceConfigSchema } from "../config/schema.js"
import { writeBoilerplate } from "../engine/ast.js"
import { upsertEnvVars } from "../engine/env.js"
import type { ServiceAdapter } from "./base.js"

export const AlgoliaAdapterConfigSchema = AlgoliaServiceConfigSchema
export type AlgoliaAdapterConfig = AlgoliaServiceConfig

export interface AlgoliaSecrets {
  applicationId: string
  indexName: string
  searchOnlyApiKey: string
  adminApiKey: string
}

const apiUrl = (applicationId: string, indexName: string) =>
  `https://${applicationId}-dsn.algolia.net/1/indexes/${encodeURIComponent(indexName)}/settings`

export class AlgoliaAdapter
implements ServiceAdapter<AlgoliaAdapterConfig, AlgoliaSecrets> {
  readonly id = "algolia"
  readonly name = "Algolia"
  readonly category = "search" as const
  readonly packages = ["algoliasearch"]

  async promptOptions(): Promise<AlgoliaAdapterConfig> {
    const { text } = await import("@clack/prompts")
    const applicationId = await text({ message: "Algolia application ID" })
    const indexName = await text({ message: "Algolia index name" })
    const searchOnlyApiKey = await text({ message: "Algolia search-only API key" })
    if (
      typeof applicationId !== "string"
      || typeof indexName !== "string"
      || typeof searchOnlyApiKey !== "string"
    ) {
      throw new Error("Cancelled")
    }
    return { enabled: true, applicationId, indexName, searchOnlyApiKey }
  }

  async provision(config: AlgoliaAdapterConfig, masterToken: string): Promise<AlgoliaSecrets> {
    const adminApiKey = masterToken.trim()
    if (!adminApiKey) {
      throw new Error("Algolia admin API key is empty")
    }
    const response = await fetch(apiUrl(config.applicationId, config.indexName), {
      headers: {
        "X-Algolia-Application-Id": config.applicationId,
        "X-Algolia-API-Key": adminApiKey,
      },
    })
    if (!response.ok) {
      throw new Error(`Algolia index lookup HTTP ${response.status}`)
    }
    return Object.defineProperty({ ...config } as unknown as AlgoliaSecrets, "adminApiKey", {
      value: adminApiKey,
      enumerable: false,
    })
  }

  async injectCode(targetDir: string, secrets: AlgoliaSecrets): Promise<void> {
    upsertEnvVars(targetDir, {
      NEXT_PUBLIC_ALGOLIA_APP_ID: secrets.applicationId,
      NEXT_PUBLIC_ALGOLIA_SEARCH_KEY: secrets.searchOnlyApiKey,
      NEXT_PUBLIC_ALGOLIA_INDEX_NAME: secrets.indexName,
    })
    writeBoilerplate(
      targetDir,
      "lib/algolia.ts",
      `import { liteClient } from "algoliasearch/lite"

export const algolia = liteClient(
  process.env.NEXT_PUBLIC_ALGOLIA_APP_ID!,
  process.env.NEXT_PUBLIC_ALGOLIA_SEARCH_KEY!,
)
export const algoliaIndexName = process.env.NEXT_PUBLIC_ALGOLIA_INDEX_NAME!
`,
    )
  }

  async validate(secrets: AlgoliaSecrets): Promise<ValidationResult> {
    try {
      const response = await fetch(apiUrl(secrets.applicationId, secrets.indexName), {
        headers: {
          "X-Algolia-Application-Id": secrets.applicationId,
          "X-Algolia-API-Key": secrets.adminApiKey,
        },
      })
      return {
        success: response.ok,
        details: response.ok
          ? `Verified Algolia index ${secrets.indexName}`
          : `Algolia HTTP ${response.status}`,
      }
    } catch (error) {
      return { success: false, details: error instanceof Error ? error.message : String(error) }
    }
  }

  async getWalkthroughData(secrets: AlgoliaSecrets): Promise<WalkthroughData> {
    return {
      resourceName: secrets.indexName,
      dashboardUrl: `https://dashboard.algolia.com/apps/${secrets.applicationId}/explorer`,
      liveStatus: { applicationId: secrets.applicationId, indexName: secrets.indexName },
    }
  }
}

export const algoliaAdapter = new AlgoliaAdapter()
