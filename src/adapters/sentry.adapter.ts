import { z } from "zod"

import type {
  SentryServiceConfig,
  ValidationResult,
  WalkthroughData,
} from "../config/schema.js"
import { SentryServiceConfigSchema } from "../config/schema.js"
import {
  createProject,
  findEntrypoint,
  writeBoilerplate,
} from "../engine/ast.js"
import { upsertEnvVars } from "../engine/env.js"
import { fetchJson, HttpError } from "../engine/http.js"
import { logger } from "../ui/logger.js"
import type { PromptOptionsContext, ServiceAdapter } from "./base.js"

/**
 * Zod schema for interactive/runtime config used by the Sentry error monitoring adapter.
 */
export const SentryAdapterConfigSchema = SentryServiceConfigSchema

/**
 * Runtime configuration for the Sentry error monitoring adapter.
 */
export type SentryAdapterConfig = SentryServiceConfig

/**
 * Secrets and resource ids produced by Sentry error monitoring provisioning.
 */
export interface SentrySecrets {
  dsn: string
  projectId: string
  projectSlug: string
  orgSlug: string
  authToken: string
  apiBaseUrl: string
}

/**
 * Zod schema for sentry project.
 */
const SentryProjectSchema = z.object({
  id: z.union([z.string(), z.number()]),
  slug: z.string(),
  name: z.string(),
})

/**
 * Zod schema for sentry project list.
 */
const SentryProjectListSchema = z.array(SentryProjectSchema)

/**
 * Zod schema for sentry org.
 */
const SentryOrgSchema = z.object({
  slug: z.string(),
  name: z.string().optional(),
  links: z.object({
    regionUrl: z.string().optional(),
    organizationUrl: z.string().optional(),
  }).optional(),
})

/**
 * Zod schema for sentry org list.
 */
const SentryOrgListSchema = z.array(SentryOrgSchema)

/**
 * Zod schema for sentry team.
 */
const SentryTeamSchema = z.object({
  slug: z.string(),
  name: z.string().optional(),
})

/**
 * Zod schema for sentry team list.
 */
const SentryTeamListSchema = z.array(SentryTeamSchema)

/**
 * Zod schema for sentry key.
 */
const SentryKeySchema = z.object({
  dsn: z.object({
    public: z.string().url(),
  }),
})

/**
 * Zod schema for sentry keys response.
 */
const SentryKeysResponseSchema = z.array(SentryKeySchema)

/**
 * Sentinel strings treated as an unset optional team slug.
 */
const BLANK_TEAM_VALUES = new Set([
  "",
  "leave blank to skip",
  "leave blank to auto-detect",
  "skip",
  "none",
  "n/a",
  "optional",
  "my-team",
  "blank",
])

/**
 * Sentry control-plane API host used for org-scoped requests.
 */
const CONTROL_PLANE_HOST = "https://sentry.io"
/**
 * Known Sentry regional API hosts tried when resolving org region.
 */
const REGION_HOSTS = ["https://us.sentry.io", "https://de.sentry.io"] as const

/**
 * Normalizes optional slug.
 */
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

/**
 * Builds auth headers for vendor API requests.
 */
function authHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
  }
}

/**
 * Reads `region_url` from a Sentry org auth token (`sntrys_` + JWT).
 * User personal tokens do not encode a region.
 */
export function regionUrlFromSentryToken(token: string): string | undefined {
  const trimmed = token.trim()
  if (!trimmed.startsWith("sntrys_")) {
    return undefined
  }
  const jwt = trimmed.slice("sntrys_".length).split("_")[0]
  if (!jwt) {
    return undefined
  }
  const parts = jwt.split(".")
  if (parts.length < 2 || !parts[1]) {
    return undefined
  }
  try {
    const payload = JSON.parse(
      Buffer.from(parts[1], "base64url").toString("utf8"),
    ) as { region_url?: unknown }
    if (typeof payload.region_url === "string" && payload.region_url.startsWith("https://")) {
      return payload.region_url.replace(/\/$/, "")
    }
  } catch {
    return undefined
  }
  return undefined
}

/**
 * Hosts to try for org lookup. Token region first, then control plane, then US/EU silos.
 */
export function sentryApiHosts(token: string): string[] {
  const fromToken = regionUrlFromSentryToken(token)
  const hosts = [CONTROL_PLANE_HOST, ...REGION_HOSTS]
  if (!fromToken) {
    return hosts
  }
  return [fromToken, ...hosts.filter((host) => host !== fromToken)]
}

/**
 * Returns whether retargetable status.
 */
function isRetargetableStatus(status: number): boolean {
  return status === 403 || status === 404
}

/**
 * Enriches sentry error with actionable context.
 */
function enrichSentryError(
  error: unknown,
  mode: "create" | "existing",
  apiBaseUrl?: string,
): Error {
  if (!(error instanceof HttpError) && !(error instanceof Error)) {
    return new Error(String(error))
  }
  const hostHint = apiBaseUrl
    ? ` API host: ${apiBaseUrl}. US orgs must use https://us.sentry.io for project endpoints.`
    : " US-hosted orgs need https://us.sentry.io (not only https://sentry.io) for projects."
  if (error instanceof HttpError && error.status === 401) {
    return new Error(
      `${error.message} — Use a User Auth Token or Org Auth Token with project:read`
      + (mode === "create" ? "/project:write" : "")
      + ". Org tokens that only have project:releases will fail.",
    )
  }
  if (error instanceof HttpError && error.status === 403) {
    return new Error(
      `${error.message} — Token authenticated but the request was forbidden.`
      + hostHint
      + (mode === "create"
        ? " Creating projects needs project:write and a real team slug."
        + " Prefer \"Use existing project\" if the project already exists."
        : " Reading project keys needs project:read on that org/project."),
    )
  }
  return error instanceof Error ? error : new Error(String(error))
}

/**
 * Sentry api context type used by this module.
 */
interface SentryApiContext {
  baseUrl: string
  orgSlug: string
}

/**
 * Adapter implementation for Sentry error monitoring.
 */
export class SentryAdapter implements ServiceAdapter<SentryAdapterConfig, SentrySecrets> {
  readonly id = "sentry"
  readonly name = "Sentry"
  readonly category = "observability" as const
  readonly packages = ["@sentry/nextjs"]

  async promptOptions(context?: PromptOptionsContext): Promise<SentryAdapterConfig> {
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
        initialValue: context?.nativeOnly ? "react-native" : "javascript-nextjs",
        options: [
          { value: "javascript-nextjs", label: "Next.js" },
          { value: "react-native", label: "React Native / Expo" },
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
      message: `Sentry team slug (blank to use "${orgSlug}")`,
      placeholder: orgSlug,
    })
    const platform = await select({
      message: "Sentry platform",
      initialValue: context?.nativeOnly ? "react-native" : "javascript-nextjs",
      options: [
        { value: "javascript-nextjs", label: "Next.js" },
        { value: "react-native", label: "React Native / Expo" },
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
    let apiBaseUrl: string | undefined
    try {
      const context = await this.resolveApiContext(config.orgSlug, masterToken)
      apiBaseUrl = context.baseUrl
      if (mode === "existing") {
        return await this.provisionExisting(config, masterToken, context)
      }
      return await this.provisionCreate(config, masterToken, context)
    } catch (error) {
      throw enrichSentryError(error, mode, apiBaseUrl)
    }
  }

  private async resolveApiContext(
    orgSlug: string,
    masterToken: string,
  ): Promise<SentryApiContext> {
    const hosts = sentryApiHosts(masterToken)
    let lastError: Error | undefined

    for (const host of hosts) {
      try {
        const org = await fetchJson<z.infer<typeof SentryOrgSchema>>(
          `${host}/api/0/organizations/${orgSlug}/?detailed=0`,
          {
            headers: authHeaders(masterToken),
            schema: SentryOrgSchema,
          },
        )
        const regionUrl = org.links?.regionUrl?.replace(/\/$/, "")
        const baseUrl = regionUrl && regionUrl.startsWith("https://") ? regionUrl : host
        logger.info(`Sentry API host: ${baseUrl} (org ${org.slug})`)
        return { baseUrl, orgSlug: org.slug }
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error))
        if (error instanceof HttpError && error.status === 401) {
          throw error
        }
        if (error instanceof HttpError && isRetargetableStatus(error.status)) {
          logger.debug(`Sentry org lookup on ${host} returned ${error.status}, trying next host`)
          continue
        }
        throw lastError
      }
    }

    const listed = await this.listOrganizations(masterToken)
    const match = listed.find(
      (org) => org.slug === orgSlug || org.name?.toLowerCase() === orgSlug.toLowerCase(),
    )
    if (match) {
      const regionUrl = match.links?.regionUrl?.replace(/\/$/, "")
      const baseUrl = regionUrl && regionUrl.startsWith("https://")
        ? regionUrl
        : (regionUrlFromSentryToken(masterToken) ?? CONTROL_PLANE_HOST)
      return { baseUrl, orgSlug: match.slug }
    }

    const slugs = listed.map((org) => org.slug).join(", ")
    const suffix = slugs ? ` Visible orgs: ${slugs}.` : ""
    throw lastError ?? new Error(
      `Could not resolve Sentry organization "${orgSlug}".${suffix}`,
    )
  }

  private async listOrganizations(
    masterToken: string,
  ): Promise<Array<z.infer<typeof SentryOrgSchema>>> {
    for (const host of sentryApiHosts(masterToken)) {
      try {
        return await fetchJson<z.infer<typeof SentryOrgListSchema>>(
          `${host}/api/0/organizations/`,
          {
            headers: authHeaders(masterToken),
            schema: SentryOrgListSchema,
          },
        )
      } catch (error) {
        if (error instanceof HttpError && isRetargetableStatus(error.status)) {
          continue
        }
        logger.debug(
          `Listing Sentry orgs on ${host} failed: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }
    return []
  }

  private async provisionExisting(
    config: SentryAdapterConfig,
    masterToken: string,
    context: SentryApiContext,
  ): Promise<SentrySecrets> {
    const projectSlug = config.projectSlug ?? config.projectName
    logger.info(`Using existing Sentry project "${projectSlug}"…`)

    const project = await this.loadProject(
      context,
      projectSlug,
      masterToken,
    )
    const dsn = await this.fetchDsn(context, project.slug, masterToken)
    logger.success(`Sentry project ready: ${project.slug}`)

    return {
      dsn,
      projectId: String(project.id),
      projectSlug: project.slug,
      orgSlug: context.orgSlug,
      authToken: masterToken,
      apiBaseUrl: context.baseUrl,
    }
  }

  private async loadProject(
    context: SentryApiContext,
    projectSlug: string,
    masterToken: string,
  ): Promise<z.infer<typeof SentryProjectSchema>> {
    try {
      return await fetchJson<z.infer<typeof SentryProjectSchema>>(
        `${context.baseUrl}/api/0/projects/${context.orgSlug}/${projectSlug}/`,
        {
          headers: authHeaders(masterToken),
          schema: SentryProjectSchema,
        },
      )
    } catch (error) {
      if (!(error instanceof HttpError) || !isRetargetableStatus(error.status)) {
        throw error
      }
      const projects = await this.listProjects(context, masterToken)
      const match = projects.find((project) =>
        project.slug === projectSlug
        || project.name.toLowerCase() === projectSlug.toLowerCase(),
      )
      if (match) {
        logger.info(`Matched Sentry project "${match.slug}" from org project list`)
        return match
      }
      const visible = projects.map((project) => project.slug).join(", ")
      throw new Error(
        `${error.message} — Project "${projectSlug}" was not readable on ${context.baseUrl}.`
        + (visible ? ` Visible projects: ${visible}.` : " No projects were visible to this token."),
      )
    }
  }

  private async listProjects(
    context: SentryApiContext,
    masterToken: string,
  ): Promise<Array<z.infer<typeof SentryProjectSchema>>> {
    try {
      return await fetchJson<z.infer<typeof SentryProjectListSchema>>(
        `${context.baseUrl}/api/0/organizations/${context.orgSlug}/projects/`,
        {
          headers: authHeaders(masterToken),
          schema: SentryProjectListSchema,
        },
      )
    } catch (error) {
      logger.debug(
        `Listing Sentry projects failed: ${error instanceof Error ? error.message : String(error)}`,
      )
      return []
    }
  }

  private async provisionCreate(
    config: SentryAdapterConfig,
    masterToken: string,
    context: SentryApiContext,
  ): Promise<SentrySecrets> {
    logger.info(`Provisioning Sentry project "${config.projectName}"…`)

    const teamSlug = await this.resolveTeamSlug(config, masterToken, context)
    const body: Record<string, unknown> = {
      name: config.projectName,
      platform: config.platform,
    }

    let project: z.infer<typeof SentryProjectSchema>
    if (teamSlug) {
      logger.info(`Creating Sentry project on team "${teamSlug}"`)
      project = await fetchJson<z.infer<typeof SentryProjectSchema>>(
        `${context.baseUrl}/api/0/teams/${context.orgSlug}/${teamSlug}/projects/`,
        {
          method: "POST",
          headers: authHeaders(masterToken),
          body,
          schema: SentryProjectSchema,
        },
      )
    } else {
      project = await fetchJson<z.infer<typeof SentryProjectSchema>>(
        `${context.baseUrl}/api/0/organizations/${context.orgSlug}/projects/`,
        {
          method: "POST",
          headers: authHeaders(masterToken),
          body,
          schema: SentryProjectSchema,
        },
      )
    }

    const dsn = await this.fetchDsn(context, project.slug, masterToken)
    logger.success(`Sentry project ready: ${project.slug}`)

    return {
      dsn,
      projectId: String(project.id),
      projectSlug: project.slug,
      orgSlug: context.orgSlug,
      authToken: masterToken,
      apiBaseUrl: context.baseUrl,
    }
  }

  private async resolveTeamSlug(
    config: SentryAdapterConfig,
    masterToken: string,
    context: SentryApiContext,
  ): Promise<string | undefined> {
    const requested = normalizeOptionalSlug(config.teamSlug)
    const teams = await this.listTeams(context, masterToken)
    if (requested) {
      const exact = teams.find((team) => team.slug === requested)
      if (exact) {
        return exact.slug
      }
      logger.warn(
        `Sentry team "${requested}" was not found; falling back to org/default team`,
      )
    }

    const orgMatch = teams.find((team) => team.slug === context.orgSlug)
    if (orgMatch) {
      logger.info(`Using Sentry team "${orgMatch.slug}" (matches org slug)`)
      return orgMatch.slug
    }
    if (teams[0]?.slug) {
      logger.info(`Using Sentry team "${teams[0].slug}"`)
      return teams[0].slug
    }
    logger.info(`Using Sentry org slug "${context.orgSlug}" as team`)
    return context.orgSlug
  }

  private async listTeams(
    context: SentryApiContext,
    masterToken: string,
  ): Promise<Array<z.infer<typeof SentryTeamSchema>>> {
    try {
      return await fetchJson<z.infer<typeof SentryTeamListSchema>>(
        `${context.baseUrl}/api/0/organizations/${context.orgSlug}/teams/`,
        {
          headers: authHeaders(masterToken),
          schema: SentryTeamListSchema,
        },
      )
    } catch (error) {
      logger.debug(
        `Listing Sentry teams failed: ${error instanceof Error ? error.message : String(error)}`,
      )
      return []
    }
  }

  private async fetchDsn(
    context: SentryApiContext,
    projectSlug: string,
    masterToken: string,
  ): Promise<string> {
    const keys = await fetchJson<z.infer<typeof SentryKeysResponseSchema>>(
      `${context.baseUrl}/api/0/projects/${context.orgSlug}/${projectSlug}/keys/`,
      {
        headers: authHeaders(masterToken),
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
    const baseUrl = secrets.apiBaseUrl || CONTROL_PLANE_HOST
    const project = await fetchJson<{ status: string; name: string }>(
      `${baseUrl}/api/0/projects/${secrets.orgSlug}/${secrets.projectSlug}/`,
      {
        headers: authHeaders(secrets.authToken),
      },
    )

    return {
      resourceName: `${secrets.orgSlug}/${secrets.projectSlug}`,
      dashboardUrl: `https://sentry.io/organizations/${secrets.orgSlug}/projects/${secrets.projectSlug}/`,
      liveStatus: {
        projectId: secrets.projectId,
        status: project.status ?? "unknown",
        name: project.name,
        apiBaseUrl: baseUrl,
        eventsIngested: "check dashboard",
      },
    }
  }
}

/**
 * Converts a Sentry DSN into the envelope ingest URL used for validation posts.
 *
 * @param dsn - Project DSN from Sentry.
 * @returns Envelope endpoint URL for the DSN host and project id.
 */
export function dsnToIngestUrl(dsn: string): string {
  const parsed = new URL(dsn)
  const projectId = parsed.pathname.replace(/^\//, "")
  return `${parsed.protocol}//${parsed.host}/api/${projectId}/envelope/`
}

/**
 * Extracts the public key (username) from a Sentry DSN URL.
 *
 * @param dsn - Project DSN from Sentry.
 */
export function extractPublicKey(dsn: string): string {
  const parsed = new URL(dsn)
  return parsed.username
}

/**
 * Builds a minimal Sentry envelope payload for synthetic validation events.
 *
 * @param dsn - Project DSN embedded in the envelope header.
 * @returns Newline-delimited envelope body ready to POST.
 */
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
    extra: { source: "@crossingcontour/bootstrap-cli" },
    timestamp: Date.now() / 1000,
  })
  return `${header}\n${itemHeader}\n${payload}`
}

/**
 * Registered ServiceAdapter for Sentry error monitoring.
 */
export const sentryAdapter = new SentryAdapter()
