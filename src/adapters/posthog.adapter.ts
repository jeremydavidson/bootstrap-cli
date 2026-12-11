import { z } from "zod"

import type {
  PostHogServiceConfig,
  ValidationResult,
  WalkthroughData,
} from "../config/schema.js"
import { PostHogServiceConfigSchema } from "../config/schema.js"
import {
  createProject,
  ensureNamedImport,
  findEntrypoint,
  writeBoilerplate,
} from "../engine/ast.js"
import { upsertEnvVars } from "../engine/env.js"
import { fetchJson, HttpError } from "../engine/http.js"
import { logger } from "../ui/logger.js"
import type { ServiceAdapter } from "./base.js"

/**
 * Zod schema for interactive/runtime config used by the PostHog product analytics adapter.
 */
export const PostHogAdapterConfigSchema = PostHogServiceConfigSchema

/**
 * Runtime configuration for the PostHog product analytics adapter.
 */
export type PostHogAdapterConfig = PostHogServiceConfig

/**
 * Secrets and resource ids produced by PostHog product analytics provisioning.
 */
export interface PostHogSecrets {
  apiKey: string
  projectId: string
  host: string
  personalApiKey: string
}

/**
 * Zod schema for post hog project.
 */
const PostHogProjectSchema = z.object({
  id: z.union([z.string(), z.number()]),
  name: z.string(),
  api_token: z.string().optional(),
})

/**
 * Zod schema for post hog project list.
 */
const PostHogProjectListSchema = z.union([
  z.array(PostHogProjectSchema),
  z.object({
    results: z.array(PostHogProjectSchema).optional(),
  }),
])

/**
 * App host from ingest.
 */
function appHostFromIngest(host: string): string {
  return host.includes("eu")
    ? "https://eu.posthog.com"
    : "https://us.posthog.com"
}

/**
 * Enriches post hog error with actionable context.
 */
function enrichPostHogError(error: unknown): Error {
  if (!(error instanceof HttpError)) {
    return error instanceof Error ? error : new Error(String(error))
  }
  if (error.status === 403 && /maximum limit of allowed projects/i.test(error.body)) {
    return new Error(
      `${error.message} — Free/hobby PostHog plans typically allow one project.`
      + " Re-run and choose \"Use existing project\" (often \"Default project\"),"
      + " then enter that project ID.",
    )
  }
  if (error.status === 401 || error.status === 403) {
    return new Error(
      `${error.message} — Use a Personal API Key (phx_…) from`
      + " PostHog → Settings → Personal API Keys, not the project write key (phc_…).",
    )
  }
  return error
}

/**
 * Adapter implementation for PostHog product analytics.
 */
export class PostHogAdapter
implements ServiceAdapter<PostHogAdapterConfig, PostHogSecrets> {
  readonly id = "posthog"
  readonly name = "PostHog"
  readonly category = "analytics" as const
  readonly packages = ["posthog-js", "posthog-node"]

  async promptOptions(): Promise<PostHogAdapterConfig> {
    const { text, select } = await import("@clack/prompts")
    const mode = await select({
      message: "PostHog project setup",
      options: [
        {
          value: "existing",
          label: "Use existing project (recommended on free plan / Default project)",
        },
        { value: "create", label: "Create a new project" },
      ],
    })
    if (typeof mode !== "string") {
      throw new Error("Cancelled")
    }

    const hostChoice = await select({
      message: "PostHog cloud region",
      options: [
        { value: "https://us.i.posthog.com", label: "US" },
        { value: "https://eu.i.posthog.com", label: "EU" },
      ],
    })
    if (typeof hostChoice !== "string") {
      throw new Error("Cancelled")
    }

    if (mode === "existing") {
      const existingProjectId = await text({
        message: "Existing PostHog project ID (Settings → Project; often a number)",
        placeholder: "12345",
        validate: (v) => (v && v.length > 0 ? undefined : "Required"),
      })
      if (typeof existingProjectId !== "string") {
        throw new Error("Cancelled")
      }
      const projectName = await text({
        message: "Label for this project (for logs only)",
        initialValue: "Default project",
      })
      return {
        enabled: true,
        mode: "existing",
        projectName: typeof projectName === "string" && projectName.length > 0
          ? projectName
          : "Default project",
        existingProjectId,
        host: hostChoice,
      }
    }

    const projectName = await text({
      message: "New PostHog project name",
      placeholder: "my-app",
      validate: (v) => (v && v.length > 0 ? undefined : "Required"),
    })
    if (typeof projectName !== "string") {
      throw new Error("Cancelled")
    }
    return {
      enabled: true,
      mode: "create",
      projectName,
      host: hostChoice,
    }
  }

  async provision(
    config: PostHogAdapterConfig,
    masterToken: string,
  ): Promise<PostHogSecrets> {
    try {
      if ((config.mode ?? "create") === "existing") {
        return await this.provisionExisting(config, masterToken)
      }
      return await this.provisionCreate(config, masterToken)
    } catch (error) {
      throw enrichPostHogError(error)
    }
  }

  private async provisionExisting(
    config: PostHogAdapterConfig,
    masterToken: string,
  ): Promise<PostHogSecrets> {
    const appHost = appHostFromIngest(config.host)
    const projectId = config.existingProjectId
    if (projectId === undefined || String(projectId).length === 0) {
      throw new Error("existingProjectId is required when mode is \"existing\"")
    }

    logger.info(`Using existing PostHog project "${projectId}"…`)
    const project = await this.fetchProject(appHost, String(projectId), masterToken)
    const apiKey = await this.resolveApiToken(appHost, project, masterToken)

    logger.success(`PostHog project ready: ${project.id}`)
    return {
      apiKey,
      projectId: String(project.id),
      host: config.host,
      personalApiKey: masterToken,
    }
  }

  private async provisionCreate(
    config: PostHogAdapterConfig,
    masterToken: string,
  ): Promise<PostHogSecrets> {
    logger.info(`Provisioning PostHog project "${config.projectName}"…`)
    const appHost = appHostFromIngest(config.host)

    try {
      const project = await fetchJson<z.infer<typeof PostHogProjectSchema>>(
        `${appHost}/api/projects/`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${masterToken}`,
          },
          body: {
            name: config.projectName,
          },
          schema: PostHogProjectSchema,
        },
      )
      const apiKey = await this.resolveApiToken(appHost, project, masterToken)
      logger.success(`PostHog project ready: ${project.id}`)
      return {
        apiKey,
        projectId: String(project.id),
        host: config.host,
        personalApiKey: masterToken,
      }
    } catch (error) {
      if (
        error instanceof HttpError
        && error.status === 403
        && /maximum limit of allowed projects/i.test(error.body)
      ) {
        logger.warn(
          "PostHog plan cannot create another project; listing existing projects…",
        )
        const existing = await this.listProjects(appHost, masterToken)
        if (existing.length === 1 && existing[0]) {
          const only = existing[0]
          logger.info(`Falling back to sole PostHog project ${only.id} (${only.name})`)
          const apiKey = await this.resolveApiToken(appHost, only, masterToken)
          return {
            apiKey,
            projectId: String(only.id),
            host: config.host,
            personalApiKey: masterToken,
          }
        }
        if (existing.length > 1) {
          const summary = existing
            .slice(0, 8)
            .map((p) => `${p.id}=${p.name}`)
            .join(", ")
          throw new Error(
            `Cannot create another PostHog project. Existing projects: ${summary}.`
            + " Re-run with mode \"existing\" and pick a project ID.",
          )
        }
      }
      throw error
    }
  }

  private async listProjects(
    appHost: string,
    masterToken: string,
  ): Promise<Array<z.infer<typeof PostHogProjectSchema>>> {
    const payload = await fetchJson<z.infer<typeof PostHogProjectListSchema>>(
      `${appHost}/api/projects/`,
      {
        headers: {
          Authorization: `Bearer ${masterToken}`,
        },
        schema: PostHogProjectListSchema,
      },
    )
    if (Array.isArray(payload)) {
      return payload
    }
    return payload.results ?? []
  }

  private async fetchProject(
    appHost: string,
    projectId: string,
    masterToken: string,
  ): Promise<z.infer<typeof PostHogProjectSchema>> {
    return fetchJson<z.infer<typeof PostHogProjectSchema>>(
      `${appHost}/api/projects/${projectId}/`,
      {
        headers: {
          Authorization: `Bearer ${masterToken}`,
        },
        schema: PostHogProjectSchema,
      },
    )
  }

  private async resolveApiToken(
    appHost: string,
    project: z.infer<typeof PostHogProjectSchema>,
    masterToken: string,
  ): Promise<string> {
    if (project.api_token) {
      return project.api_token
    }
    const detail = await this.fetchProject(appHost, String(project.id), masterToken)
    if (!detail.api_token) {
      throw new Error(`PostHog project ${project.id} is missing api_token`)
    }
    return detail.api_token
  }

  async injectCode(
    targetDir: string,
    secrets: PostHogSecrets,
    _config: PostHogAdapterConfig,
  ): Promise<void> {
    upsertEnvVars(targetDir, {
      NEXT_PUBLIC_POSTHOG_KEY: secrets.apiKey,
      NEXT_PUBLIC_POSTHOG_HOST: secrets.host,
      POSTHOG_API_KEY: secrets.apiKey,
      POSTHOG_HOST: secrets.host,
      POSTHOG_PROJECT_ID: secrets.projectId,
    })

    writeBoilerplate(
      targetDir,
      "lib/posthog.ts",
      `import { PostHog } from "posthog-node"

export function createPostHogClient(): PostHog {
  return new PostHog(process.env.POSTHOG_API_KEY!, {
    host: process.env.POSTHOG_HOST ?? "https://us.i.posthog.com",
  })
}

export const posthog = createPostHogClient()
`,
    )

    writeBoilerplate(
      targetDir,
      "components/posthog-provider.tsx",
      `"use client"

import posthog from "posthog-js"
import { PostHogProvider as PHProvider } from "posthog-js/react"
import { useEffect, type ReactNode } from "react"

export function PostHogProvider({ children }: { children: ReactNode }) {
  useEffect(() => {
    const key = process.env.NEXT_PUBLIC_POSTHOG_KEY
    if (!key) {
      return
    }
    posthog.init(key, {
      api_host: process.env.NEXT_PUBLIC_POSTHOG_HOST,
      capture_pageview: true,
    })
  }, [])

  return <PHProvider client={posthog}>{children}</PHProvider>
}
`,
    )

    const entry = findEntrypoint(targetDir)
    if (entry && (entry.includes("layout") || entry.includes("_app"))) {
      const project = createProject(targetDir)
      const sourceFile = project.addSourceFileAtPathIfExists(entry)
        ?? project.addSourceFileAtPath(entry)
      ensureNamedImport(
        sourceFile,
        "@/components/posthog-provider",
        ["PostHogProvider"],
      )
      await sourceFile.save()
    }
  }

  async validate(
    secrets: PostHogSecrets,
    _config: PostHogAdapterConfig,
  ): Promise<ValidationResult> {
    try {
      const response = await fetch(`${secrets.host}/capture/`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          api_key: secrets.apiKey,
          event: "$bootstrap_test",
          properties: {
            distinct_id: "bootstrap-cli",
            source: "@crossingcontour/bootstrap-cli",
            $lib: "bootstrap-cli",
          },
        }),
      })

      if (!response.ok) {
        const body = await response.text()
        return {
          success: false,
          details: `PostHog capture returned ${response.status}: ${body.slice(0, 120)}`,
        }
      }

      return {
        success: true,
        details: "Emitted $bootstrap_test event to PostHog",
      }
    } catch (error) {
      return {
        success: false,
        details: error instanceof Error ? error.message : String(error),
      }
    }
  }

  async getWalkthroughData(
    secrets: PostHogSecrets,
    _config: PostHogAdapterConfig,
  ): Promise<WalkthroughData> {
    const appHost = appHostFromIngest(secrets.host)
    const project = await fetchJson<{ name: string; id: number | string }>(
      `${appHost}/api/projects/${secrets.projectId}/`,
      {
        headers: {
          Authorization: `Bearer ${secrets.personalApiKey}`,
        },
      },
    )

    return {
      resourceName: project.name ?? `project-${secrets.projectId}`,
      dashboardUrl: `${appHost}/project/${secrets.projectId}`,
      liveStatus: {
        projectId: secrets.projectId,
        host: secrets.host,
        eventsIngested: "check activity",
      },
    }
  }
}

/**
 * Registered ServiceAdapter for PostHog product analytics.
 */
export const posthogAdapter = new PostHogAdapter()
