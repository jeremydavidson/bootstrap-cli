import { existsSync, readFileSync } from "node:fs"

import type {
  SupabaseServiceConfig,
  ValidationResult,
  WalkthroughData,
} from "../config/schema.js"
import { SupabaseServiceConfigSchema } from "../config/schema.js"
import { writeBoilerplate } from "../engine/ast.js"
import { upsertEnvVars } from "../engine/env.js"
import { logger } from "../ui/logger.js"
import type { ServiceAdapter } from "./base.js"

export const SupabaseAdapterConfigSchema = SupabaseServiceConfigSchema
export type SupabaseAdapterConfig = SupabaseServiceConfig

export interface SupabaseSecrets {
  projectRef: string
  projectUrl: string
  anonKey: string
  serviceRoleKey: string
}

export class SupabaseAdapter
implements ServiceAdapter<SupabaseAdapterConfig, SupabaseSecrets> {
  readonly id = "supabase"
  readonly name = "Supabase"
  readonly category = "database" as const
  readonly packages = ["@supabase/ssr", "@supabase/supabase-js"]

  async promptOptions(): Promise<SupabaseAdapterConfig> {
    const { text } = await import("@clack/prompts")
    const projectRef = await text({
      message: "Supabase project ref",
      placeholder: "project-ref",
      validate: (value) => value ? undefined : "Required",
    })
    const projectUrl = await text({
      message: "Supabase project URL",
      placeholder: "https://project-ref.supabase.co",
      validate: (value) => value.startsWith("https://") ? undefined : "Use an HTTPS URL",
    })
    const anonKey = await text({
      message: "Supabase publishable anon key",
      placeholder: "your-anon-key",
      validate: (value) => value ? undefined : "Required",
    })
    if (![projectRef, projectUrl, anonKey].every((value) => typeof value === "string")) {
      throw new Error("Cancelled")
    }
    return {
      enabled: true,
      projectRef: projectRef as string,
      projectUrl: projectUrl as string,
      anonKey: anonKey as string,
    }
  }

  async provision(
    config: SupabaseAdapterConfig,
    masterToken: string,
  ): Promise<SupabaseSecrets> {
    const serviceRoleKey = masterToken.trim()
    if (!serviceRoleKey) {
      throw new Error("Supabase service role key is empty")
    }
    logger.success(`Supabase project ready: ${config.projectRef}`)
    return {
      ...config,
      projectUrl: config.projectUrl.replace(/\/+$/, ""),
      serviceRoleKey,
    }
  }

  async injectCode(
    targetDir: string,
    secrets: SupabaseSecrets,
    _config: SupabaseAdapterConfig,
  ): Promise<void> {
    const appDirectory = existsSync(`${targetDir}/app`)
      ? ""
      : existsSync(`${targetDir}/src/app`) ? "src" : ""
    const prefix = appDirectory ? `${appDirectory}/` : ""
    const nextPackage = existsSync(`${targetDir}/package.json`)
      ? readFileSync(`${targetDir}/package.json`, "utf8")
      : ""
    const nextVersion = nextPackage.match(
      /["']next["']\s*:\s*["'][^"']*?(\d+)/,
    )?.[1]
    const entrypointName = nextVersion === "16"
      ? "proxy.ts"
      : "middleware.ts"
    const existingEntrypoint = [
      `${prefix}proxy.ts`,
      `${prefix}proxy.js`,
      `${prefix}proxy.mjs`,
      `${prefix}proxy.tsx`,
      `${prefix}proxy.jsx`,
      `${prefix}proxy.mts`,
      `${prefix}middleware.ts`,
      `${prefix}middleware.js`,
      `${prefix}middleware.mjs`,
      `${prefix}middleware.tsx`,
      `${prefix}middleware.jsx`,
      `${prefix}middleware.mts`,
    ].find((path) => existsSync(`${targetDir}/${path}`))
    if (existingEntrypoint) {
      throw new Error(
        `${existingEntrypoint} already exists; `
        + "import updateSupabaseSession into it manually",
      )
    }
    upsertEnvVars(targetDir, {
      NEXT_PUBLIC_SUPABASE_URL: secrets.projectUrl.replace(/\/+$/, ""),
      NEXT_PUBLIC_SUPABASE_ANON_KEY: secrets.anonKey,
      SUPABASE_SERVICE_ROLE_KEY: secrets.serviceRoleKey,
      SUPABASE_PROJECT_REF: secrets.projectRef,
    })
    writeBoilerplate(
      targetDir,
      `${prefix}lib/supabase/server.ts`,
      `import { createServerClient } from "@supabase/ssr"
import { cookies } from "next/headers"

export async function createSupabaseServerClient() {
  const cookieStore = await cookies()
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll: () => cookieStore.getAll(),
        setAll: (cookiesToSet) => {
          try {
            cookiesToSet.forEach(({ name, value, options }) => cookieStore.set(name, value, options))
          } catch {
            // Server components cannot always mutate cookies.
          }
        },
      },
    },
  )
}
`,
    )
    writeBoilerplate(
      targetDir,
      `${prefix}lib/supabase/middleware.ts`,
      `import { createServerClient } from "@supabase/ssr"
import { NextResponse, type NextRequest } from "next/server"

export async function updateSupabaseSession(request: NextRequest) {
  let response = NextResponse.next({ request })
  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll: (cookiesToSet) => {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value))
          response = NextResponse.next({ request })
          cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options))
        },
      },
    },
  )
  await supabase.auth.getUser()
  return response
}
`,
    )
    writeBoilerplate(
      targetDir,
      `${prefix}${entrypointName}`,
      `import type { NextRequest } from "next/server"
import { updateSupabaseSession } from "./lib/supabase/middleware"

export async function ${entrypointName === "proxy.ts" ? "proxy" : "middleware"}(
  request: NextRequest,
) {
  return updateSupabaseSession(request)
}
`,
    )
  }

  async validate(
    secrets: SupabaseSecrets,
    _config: SupabaseAdapterConfig,
  ): Promise<ValidationResult> {
    try {
      for (const [label, key] of [
        ["anon", secrets.anonKey],
        ["service role", secrets.serviceRoleKey],
      ] as const) {
        const response = await fetch(`${secrets.projectUrl}/auth/v1/settings`, {
          headers: {
            apikey: key,
            Authorization: `Bearer ${key}`,
          },
        })
        if (!response.ok) {
          return { success: false, details: `Supabase ${label} key HTTP ${response.status}` }
        }
      }
      return { success: true, details: `Verified Supabase project ${secrets.projectRef}` }
    } catch (error) {
      return {
        success: false,
        details: error instanceof Error ? error.message : String(error),
      }
    }
  }

  async getWalkthroughData(
    secrets: SupabaseSecrets,
    _config: SupabaseAdapterConfig,
  ): Promise<WalkthroughData> {
    return {
      resourceName: secrets.projectRef,
      dashboardUrl: `https://supabase.com/dashboard/project/${secrets.projectRef}`,
      liveStatus: {
        projectRef: secrets.projectRef,
        projectUrl: secrets.projectUrl,
      },
    }
  }
}

export const supabaseAdapter = new SupabaseAdapter()
