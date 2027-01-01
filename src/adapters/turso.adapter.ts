import { z } from "zod"

import { DEFAULT_TURSO_AWS_LOCATION } from "../config/aws-region.js"
import type {
  TursoServiceConfig,
  ValidationResult,
  WalkthroughData,
} from "../config/schema.js"
import { TursoServiceConfigSchema } from "../config/schema.js"
import { writeBoilerplate } from "../engine/ast.js"
import { upsertEnvVars } from "../engine/env.js"
import { fetchJson } from "../engine/http.js"
import { logger } from "../ui/logger.js"
import type { ServiceAdapter } from "./base.js"

/**
 * Zod schema for interactive/runtime config used by the Turso / libSQL database adapter.
 */
export const TursoAdapterConfigSchema = TursoServiceConfigSchema

/**
 * Runtime configuration for the Turso / libSQL database adapter.
 */
export type TursoAdapterConfig = TursoServiceConfig

/**
 * Secrets and resource ids produced by Turso / libSQL database provisioning.
 */
export interface TursoSecrets {
  databaseName: string
  orgSlug: string
  databaseUrl: string
  authToken: string
  apiToken: string
}

/**
 * Zod schema for turso database.
 */
const TursoDatabaseSchema = z.object({
  Database: z.object({
    Name: z.string(),
    Hostname: z.string().optional(),
    DbId: z.string().optional(),
  }).optional(),
  database: z.object({
    Name: z.string().optional(),
    name: z.string().optional(),
    Hostname: z.string().optional(),
    hostname: z.string().optional(),
  }).optional(),
}).passthrough()

/**
 * Zod schema for turso token.
 */
const TursoTokenSchema = z.object({
  jwt: z.string().optional(),
  token: z.string().optional(),
}).passthrough()

/**
 * Adapter implementation for Turso / libSQL database.
 */
export class TursoAdapter
implements ServiceAdapter<TursoAdapterConfig, TursoSecrets> {
  readonly id = "turso"
  readonly name = "Turso"
  readonly category = "database" as const
  readonly packages = ["@libsql/client"]

  async promptOptions(): Promise<TursoAdapterConfig> {
    const { text } = await import("@clack/prompts")
    const orgSlug = await text({
      message: "Turso organization slug",
      validate: (v) => (v && v.length > 0 ? undefined : "Required"),
    })
    if (typeof orgSlug !== "string") {
      throw new Error("Cancelled")
    }
    const databaseName = await text({
      message: "Database name (lowercase, hyphens ok)",
      placeholder: "my-app-db",
      validate: (v) => {
        if (!v) {
          return "Required"
        }
        if (!/^[a-z0-9-]+$/.test(v)) {
          return "Use lowercase letters, numbers, and hyphens only"
        }
        return undefined
      },
    })
    if (typeof databaseName !== "string") {
      throw new Error("Cancelled")
    }
    const group = await text({
      message: "Turso group",
      initialValue: "default",
    })
    const location = await text({
      message: "Primary location",
      initialValue: DEFAULT_TURSO_AWS_LOCATION,
    })

    return {
      enabled: true,
      orgSlug,
      databaseName,
      group: typeof group === "string" && group.length > 0 ? group : "default",
      location: typeof location === "string" && location.length > 0
        ? location
        : DEFAULT_TURSO_AWS_LOCATION,
    }
  }

  async provision(
    config: TursoAdapterConfig,
    masterToken: string,
  ): Promise<TursoSecrets> {
    logger.info(`Provisioning Turso database "${config.databaseName}"…`)

    const created = await fetchJson<z.infer<typeof TursoDatabaseSchema>>(
      `https://api.turso.tech/v1/organizations/${config.orgSlug}/databases`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${masterToken}`,
        },
        body: {
          name: config.databaseName,
          group: config.group,
          location: config.location,
        },
        schema: TursoDatabaseSchema,
      },
    )

    const hostname =
      created.Database?.Hostname
      ?? created.database?.Hostname
      ?? created.database?.hostname
      ?? `${config.databaseName}-${config.orgSlug}.turso.io`

    const tokenResponse = await fetchJson<z.infer<typeof TursoTokenSchema>>(
      `https://api.turso.tech/v1/organizations/${config.orgSlug}/databases/${config.databaseName}/auth/tokens`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${masterToken}`,
        },
        body: {
          expiration: "never",
          authorization: "full-access",
        },
        schema: TursoTokenSchema,
      },
    )

    const dbAuthToken = tokenResponse.jwt ?? tokenResponse.token
    if (!dbAuthToken) {
      throw new Error("Turso database created but auth token was missing")
    }

    const databaseUrl = `libsql://${hostname}`

    logger.success(`Turso database ready: ${config.databaseName}`)

    return {
      databaseName: config.databaseName,
      orgSlug: config.orgSlug,
      databaseUrl,
      authToken: dbAuthToken,
      apiToken: masterToken,
    }
  }

  async injectCode(
    targetDir: string,
    secrets: TursoSecrets,
    _config: TursoAdapterConfig,
  ): Promise<void> {
    upsertEnvVars(targetDir, {
      TURSO_DATABASE_URL: secrets.databaseUrl,
      TURSO_AUTH_TOKEN: secrets.authToken,
    })

    writeBoilerplate(
      targetDir,
      "lib/turso.ts",
      `import { createClient } from "@libsql/client"

export const turso = createClient({
  url: process.env.TURSO_DATABASE_URL!,
  authToken: process.env.TURSO_AUTH_TOKEN,
})
`,
    )
  }

  async validate(
    secrets: TursoSecrets,
    _config: TursoAdapterConfig,
  ): Promise<ValidationResult> {
    try {
      const detail = await fetchJson<{
        database?: { Name?: string; name?: string }
        Database?: { Name?: string }
      }>(
        `https://api.turso.tech/v1/organizations/${secrets.orgSlug}/databases/${secrets.databaseName}`,
        {
          headers: {
            Authorization: `Bearer ${secrets.apiToken}`,
          },
        },
      )

      const name =
        detail.Database?.Name
        ?? detail.database?.Name
        ?? detail.database?.name

      return {
        success: Boolean(name),
        details: name
          ? `Verified Turso database "${name}" is reachable via API`
          : "Database lookup returned an unexpected payload",
      }
    } catch (error) {
      return {
        success: false,
        details: error instanceof Error ? error.message : String(error),
      }
    }
  }

  async getWalkthroughData(
    secrets: TursoSecrets,
    _config: TursoAdapterConfig,
  ): Promise<WalkthroughData> {
    return {
      resourceName: secrets.databaseName,
      dashboardUrl: `https://turso.tech/app/${secrets.orgSlug}/databases/${secrets.databaseName}`,
      liveStatus: {
        databaseUrl: secrets.databaseUrl,
        orgSlug: secrets.orgSlug,
        status: "provisioned",
      },
    }
  }
}

/**
 * Registered ServiceAdapter for Turso / libSQL database.
 */
export const tursoAdapter = new TursoAdapter()
