import { z } from "zod"

import type {
  ValidationResult,
  WalkthroughData,
} from "../config/schema.js"
import {
  createProject,
  findEntrypoint,
  writeBoilerplate,
} from "../engine/ast.js"
import { upsertEnvVars } from "../engine/env.js"
import { fetchJson, HttpError } from "../engine/http.js"
import { logger } from "../ui/logger.js"
import type { ServiceAdapter } from "./base.js"

export const SentryAdapterConfigSchema = z.object({
  enabled: z.boolean().default(true),
  mode: z.enum(["create", "existing"]).default("create"),
  orgSlug: z.string().min(1),
  teamSlug: z.string().min(1).optional(),
  projectName: z.string().min(1),
  projectSlug: z.string().min(1).optional(),
  platform: z.enum(["javascript-nextjs", "javascript", "node"]).default("javascript-nextjs"),
})

export type SentryAdapterConfig = z.infer<typeof SentryAdapterConfigSchema>

export interface SentrySecrets {
  dsn: string
  projectId: string
  projectSlug: string
  orgSlug: string
  authToken: string
}

const SentryProjectSchema = z.object({
  id: z.union([z.string(), z.number()]),
  slug: z.string(),
  name: z.string(),
})

const SentryKeySchema = z.object({
  dsn: z.object({
    public: z.string().url(),
  }),
})

const SentryKeysResponseSchema = z.array(SentryKeySchema)

const BLANK_TEAM_VALUES = new Set([
  "",
  "leave blank to skip",
  "skip",
  "none",
  "n/a",
])

function normalizeOptionalSlug(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined
  }
  const trimmed = value.trim()
  if (BLANK_TEAM_VALUES.has(trimmed.toLowerCase())) {
    return undefined
  }
  return trimmed
}

function enrichSentryError(error: unknown, mode: "create" | "existing"): Error {
  if (!(error instanceof HttpError)) {
    return error instanceof Error ? error : new Error(String(error))
  }
  if (error.status === 401) {
    return new Error(
      `${error.message} — Use a User Auth Token or Org Auth Token with project:read`
      + (mode === "create" ? "/project:write" : "")
      + ". Org tokens that only have project:releases will fail.",
    )
  }
  if (error.status === 403) {
    return new Error(
      `${error.message} — Token authenticated but lacks permission.`
      + (mode === "create"
        ? " Creating projects needs project:write (and often a team slug)."
          + " Prefer \"Use existing project\" if the project already exists,"
          + " or create a token at Settings → Auth Tokens / Developer Settings"
          + " with project:write + org:read."
        : " Reading project keys needs project:read on that org/project."),
    )
  }
  return error
}

export class SentryAdapter
implements ServiceAdapter<SentryAdapterConfig, SentrySecrets> {
  readonly id = "sentry"
  readonly name = "Sentry"
  readonly category = "observability" as const
  readonly packages = ["@sentry/nextjs"]

  async promptOptions(): Promise<SentryAdapterConfig> {
    const { text, select } = await import("@clack/prompts")
    const mode = await select({
      message: "Sentry project setup",
      options: [
        {
          value: "existing",
          label: "Use existing project (recommended if create is restricted)",
        },
        { value: "create", label: "Create a new project" },
      ],
    })
    if (typeof mode !== "string") {
      throw new Error("Cancelled")
    }

    const orgSlug = await text({
      message: "Sentry organization slug",
      validate: (v) => (v && v.length > 0 ? undefined : "Required"),
    })
    if (typeof orgSlug !== "string") {
      throw new Error("Cancelled")
    }

    if (mode === "existing") {
      const projectSlug = await text({
        message: "Existing Sentry project slug",
        placeholder: "my-app",
        validate: (v) => (v && v.length > 0 ? undefined : "Required"),
      })
      if (typeof projectSlug !== "string") {
        throw new Error("Cancelled")
      }
      const platform = await select({
        message: "Sentry platform (for local config files)",
        options: [
          { value: "javascript-nextjs", label: "Next.js" },
          { value: "javascript", label: "Browser JS" },
          { value: "node", label: "Node.js" },
        ],
      })
      if (typeof platform !== "string") {
        throw new Error("Cancelled")
      }
      return {
        enabled: true,
        mode: "existing",
        orgSlug,
        projectName: projectSlug,
        projectSlug,
        platform: platform as SentryAdapterConfig["platform"],
      }
    }

    const projectName = await text({
      message: "New Sentry project name",
      placeholder: "my-app",
      validate: (v) => (v && v.length > 0 ? undefined : "Required"),
    })
    if (typeof projectName !== "string") {
      throw new Error("Cancelled")
    }
    const teamSlugRaw = await text({
      message: "Sentry team slug (recommended for create; blank to skip)",
      placeholder: "my-team",
    })
    const platform = await select({
      message: "Sentry platform",
      options: [
        { value: "javascript-nextjs", label: "Next.js" },
        { value: "javascript", label: "Browser JS" },
        { value: "node", label: "Node.js" },
      ],
    })
    if (typeof platform !== "string") {
      throw new Error("Cancelled")
    }
    return {
      enabled: true,
      mode: "create",
      orgSlug,
      projectName,
      teamSlug: normalizeOptionalSlug(teamSlugRaw),
      platform: platform as SentryAdapterConfig["platform"],
    }
  }

  async provision(
    config: SentryAdapterConfig,
    masterToken: string,
  ): Promise<SentrySecrets> {
    const mode = config.mode ?? "create"
    try {
      if (mode === "existing") {
        return await this.provisionExisting(config, masterToken)
      }
      return await this.provisionCreate(config, masterToken)
    } catch (error) {
      throw enrichSentryError(error, mode)
    }
  }

  private async provisionExisting(
    config: SentryAdapterConfig,
    masterToken: string,
  ): Promise<SentrySecrets> {
    const projectSlug = config.projectSlug ?? config.projectName
    logger.info(`Using existing Sentry project "${projectSlug}"…`)

    const project = await fetchJson<z.infer<typeof SentryProjectSchema>>(
      `https://sentry.io/api/0/projects/${config.orgSlug}/${projectSlug}/`,
      {
        headers: {
          Authorization: `Bearer ${masterToken}`,
        },
        schema: SentryProjectSchema,
      },
    )

    const dsn = await this.fetchDsn(config.orgSlug, project.slug, masterToken)
    logger.success(`Sentry project ready: ${project.slug}`)

    return {
      dsn,
      projectId: String(project.id),
      projectSlug: project.slug,
      orgSlug: config.orgSlug,
      authToken: masterToken,
    }
  }

  private async provisionCreate(
    config: SentryAdapterConfig,
    masterToken: string,
  ): Promise<SentrySecrets> {
    logger.info(`Provisioning Sentry project "${config.projectName}"…`)

    const teamSlug = normalizeOptionalSlug(config.teamSlug)
    const body: Record<string, unknown> = {
      name: config.projectName,
      platform: config.platform,
    }

    let project: z.infer<typeof SentryProjectSchema>
    if (teamSlug) {
      project = await fetchJson<z.infer<typeof SentryProjectSchema>>(
        `https://sentry.io/api/0/teams/${config.orgSlug}/${teamSlug}/projects/`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${masterToken}`,
          },
          body,
          schema: SentryProjectSchema,
        },
      )
    } else {
      project = await fetchJson<z.infer<typeof SentryProjectSchema>>(
        `https://sentry.io/api/0/organizations/${config.orgSlug}/projects/`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${masterToken}`,
          },
          body,
          schema: SentryProjectSchema,
        },
      )
    }

    const dsn = await this.fetchDsn(config.orgSlug, project.slug, masterToken)
    logger.success(`Sentry project ready: ${project.slug}`)

    return {
      dsn,
      projectId: String(project.id),
      projectSlug: project.slug,
      orgSlug: config.orgSlug,
      authToken: masterToken,
    }
  }

  private async fetchDsn(
    orgSlug: string,
    projectSlug: string,
    masterToken: string,
  ): Promise<string> {
    const keys = await fetchJson<z.infer<typeof SentryKeysResponseSchema>>(
      `https://sentry.io/api/0/projects/${orgSlug}/${projectSlug}/keys/`,
      {
        headers: {
          Authorization: `Bearer ${masterToken}`,
        },
        schema: SentryKeysResponseSchema,
      },
    )
    const dsn = keys[0]?.dsn.public
    if (!dsn) {
      throw new Error("Sentry project found but no DSN key was returned")
    }
    return dsn
  }

  async injectCode(
    targetDir: string,
    secrets: SentrySecrets,
    _config: SentryAdapterConfig,
  ): Promise<void> {
    upsertEnvVars(targetDir, {
      SENTRY_DSN: secrets.dsn,
      NEXT_PUBLIC_SENTRY_DSN: secrets.dsn,
      SENTRY_ORG: secrets.orgSlug,
      SENTRY_PROJECT: secrets.projectSlug,
    })

    writeBoilerplate(
      targetDir,
      "sentry.client.config.ts",
      `import * as Sentry from "@sentry/nextjs"

Sentry.init({
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
  tracesSampleRate: 1.0,
  debug: false,
})
`,
    )

    writeBoilerplate(
      targetDir,
      "sentry.server.config.ts",
      `import * as Sentry from "@sentry/nextjs"

Sentry.init({
  dsn: process.env.SENTRY_DSN,
  tracesSampleRate: 1.0,
  debug: false,
})
`,
    )

    writeBoilerplate(
      targetDir,
      "sentry.edge.config.ts",
      `import * as Sentry from "@sentry/nextjs"

Sentry.init({
  dsn: process.env.SENTRY_DSN,
  tracesSampleRate: 1.0,
  debug: false,
})
`,
    )

    const entry = findEntrypoint(targetDir)
    if (entry) {
      const project = createProject(targetDir)
      const sourceFile = project.addSourceFileAtPathIfExists(entry)
        ?? project.addSourceFileAtPath(entry)
      const text = sourceFile.getFullText()
      if (!text.includes("@sentry/nextjs")) {
        sourceFile.insertStatements(
          0,
          "import * as Sentry from \"@sentry/nextjs\"",
        )
        await sourceFile.save()
      }
    }
  }

  async validate(
    secrets: SentrySecrets,
    _config: SentryAdapterConfig,
  ): Promise<ValidationResult> {
    try {
      const envelope = buildSentryTestEnvelope(secrets.dsn)
      const ingestUrl = dsnToIngestUrl(secrets.dsn)

      const response = await fetch(ingestUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-sentry-envelope",
          "X-Sentry-Auth": `Sentry sentry_version=7, sentry_key=${extractPublicKey(secrets.dsn)}`,
        },
        body: envelope,
      })

      if (!response.ok) {
        const body = await response.text()
        return {
          success: false,
          details: `Sentry ingest returned ${response.status}: ${body.slice(0, 120)}`,
        }
      }

      return {
        success: true,
        details: "Dispatched bootstrap test exception to Sentry ingest endpoint",
      }
    } catch (error) {
      return {
        success: false,
        details: error instanceof Error ? error.message : String(error),
      }
    }
  }

  async getWalkthroughData(
    secrets: SentrySecrets,
    _config: SentryAdapterConfig,
  ): Promise<WalkthroughData> {
    const project = await fetchJson<{ status: string; name: string }>(
      `https://sentry.io/api/0/projects/${secrets.orgSlug}/${secrets.projectSlug}/`,
      {
        headers: {
          Authorization: `Bearer ${secrets.authToken}`,
        },
      },
    )

    return {
      resourceName: `${secrets.orgSlug}/${secrets.projectSlug}`,
      dashboardUrl: `https://sentry.io/organizations/${secrets.orgSlug}/projects/${secrets.projectSlug}/`,
      liveStatus: {
        projectId: secrets.projectId,
        status: project.status ?? "unknown",
        name: project.name,
        eventsIngested: "check dashboard",
      },
    }
  }
}

export function dsnToIngestUrl(dsn: string): string {
  const parsed = new URL(dsn)
  const projectId = parsed.pathname.replace(/^\//, "")
  return `${parsed.protocol}//${parsed.host}/api/${projectId}/envelope/`
}

export function extractPublicKey(dsn: string): string {
  const parsed = new URL(dsn)
  return parsed.username
}

export function buildSentryTestEnvelope(dsn: string): string {
  const eventId = crypto.randomUUID().replace(/-/g, "")
  const header = JSON.stringify({
    event_id: eventId,
    sent_at: new Date().toISOString(),
    dsn,
    sdk: { name: "bootstrap-cli", version: "0.1.0" },
  })
  const itemHeader = JSON.stringify({
    type: "event",
    content_type: "application/json",
  })
  const payload = JSON.stringify({
    event_id: eventId,
    platform: "node",
    level: "error",
    message: "bootstrap-cli test exception",
    tags: { bootstrap: "true" },
    extra: { source: "@org/bootstrap-cli" },
    timestamp: Date.now() / 1000,
  })
  return `${header}\n${itemHeader}\n${payload}`
}

export const sentryAdapter = new SentryAdapter()
