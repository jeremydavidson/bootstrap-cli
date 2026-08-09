import { z } from "zod"

import type {
  ValidationResult,
  WalkthroughData,
} from "../config/schema.js"
import {
  createProject,
  ensureNamedImport,
  findEntrypoint,
  writeBoilerplate,
} from "../engine/ast.js"
import { upsertEnvVars } from "../engine/env.js"
import { fetchJson } from "../engine/http.js"
import { logger } from "../ui/logger.js"
import type { ServiceAdapter } from "./base.js"

export const PostHogAdapterConfigSchema = z.object({
  enabled: z.boolean().default(true),
  projectName: z.string().min(1),
  host: z.string().url().default("https://us.i.posthog.com"),
})

export type PostHogAdapterConfig = z.infer<typeof PostHogAdapterConfigSchema>

export interface PostHogSecrets {
  apiKey: string
  projectId: string
  host: string
  personalApiKey: string
}

const PostHogProjectSchema = z.object({
  id: z.union([z.string(), z.number()]),
  name: z.string(),
  api_token: z.string().optional(),
})

export class PostHogAdapter
implements ServiceAdapter<PostHogAdapterConfig, PostHogSecrets> {
  readonly id = "posthog"
  readonly name = "PostHog"
  readonly category = "analytics" as const
  readonly packages = ["posthog-js", "posthog-node"]

  async promptOptions(): Promise<PostHogAdapterConfig> {
    const { text, select } = await import("@clack/prompts")
    const projectName = await text({
      message: "PostHog project name",
      placeholder: "my-app",
      validate: (v) => (v && v.length > 0 ? undefined : "Required"),
    })
    if (typeof projectName !== "string") {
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
    return {
      enabled: true,
      projectName,
      host: hostChoice,
    }
  }

  async provision(
    config: PostHogAdapterConfig,
    masterToken: string,
  ): Promise<PostHogSecrets> {
    logger.info(`Provisioning PostHog project "${config.projectName}"…`)

    const appHost = config.host.includes("eu")
      ? "https://eu.posthog.com"
      : "https://us.posthog.com"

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

    let apiKey = project.api_token
    if (!apiKey) {
      const detail = await fetchJson<{ api_token: string }>(
        `${appHost}/api/projects/${project.id}/`,
        {
          headers: {
            Authorization: `Bearer ${masterToken}`,
          },
        },
      )
      apiKey = detail.api_token
    }

    if (!apiKey) {
      throw new Error("PostHog project created but api_token was missing")
    }

    logger.success(`PostHog project ready: ${project.id}`)

    return {
      apiKey,
      projectId: String(project.id),
      host: config.host,
      personalApiKey: masterToken,
    }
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
            source: "@org/bootstrap-cli",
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
    const appHost = secrets.host.includes("eu")
      ? "https://eu.posthog.com"
      : "https://us.posthog.com"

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

export const posthogAdapter = new PostHogAdapter()
