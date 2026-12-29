import type { ServiceId } from "../../config/schema.js"

/**
 * One generated client module for a service that runs inside the app bundle.
 */
export interface ClientModule {
  files: Record<string, string>
  packages: string[]
  plugins: string[]
  integratedBy: string[]
}

function sentry(): ClientModule {
  return {
    packages: ["@sentry/react-native"],
    plugins: ["@sentry/react-native"],
    integratedBy: ["@sentry/react-native", "sentry-expo"],
    files: {
      "sentry.ts": `import * as Sentry from "@sentry/react-native"

export function initSentry(): void {
  const dsn = process.env.EXPO_PUBLIC_SENTRY_DSN
  if (dsn) {
    Sentry.init({ dsn, tracesSampleRate: 1.0 })
  }
}

export const wrapWithSentry = Sentry.wrap
`,
    },
  }
}

function posthog(): ClientModule {
  return {
    packages: [
      "posthog-react-native",
      "expo-file-system",
      "expo-application",
      "expo-device",
      "expo-localization",
    ],
    plugins: [],
    integratedBy: ["posthog-react-native"],
    files: {
      "posthog.tsx": `import { PostHogProvider } from "posthog-react-native"
import type { ReactNode } from "react"

export function PostHogBootstrapProvider({ children }: { children: ReactNode }) {
  const apiKey = process.env.EXPO_PUBLIC_POSTHOG_KEY
  if (!apiKey) {
    return <>{children}</>
  }
  return (
    <PostHogProvider projectToken={apiKey} options={{ host: process.env.EXPO_PUBLIC_POSTHOG_HOST }}>
      {children}
    </PostHogProvider>
  )
}
`,
    },
  }
}

function clerk(dependencies: Record<string, string>): ClientModule {
  const sdk = dependencies["@clerk/clerk-expo"] ? "@clerk/clerk-expo" : "@clerk/expo"
  return {
    packages: [sdk, "expo-secure-store", "expo-auth-session", "expo-web-browser"],
    plugins: sdk === "@clerk/expo" ? ["@clerk/expo", "expo-secure-store"] : ["expo-secure-store"],
    integratedBy: ["@clerk/expo", "@clerk/clerk-expo"],
    files: {
      "clerk.tsx": `import { ClerkProvider } from "${sdk}"
import { tokenCache } from "${sdk}/token-cache"
import type { ReactNode } from "react"

export function ClerkBootstrapProvider({ children }: { children: ReactNode }) {
  return (
    <ClerkProvider
      publishableKey={process.env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY ?? ""}
      tokenCache={tokenCache}
    >
      {children}
    </ClerkProvider>
  )
}
`,
    },
  }
}

function stripe(): ClientModule {
  return {
    packages: ["@stripe/stripe-react-native"],
    plugins: ["@stripe/stripe-react-native"],
    integratedBy: ["@stripe/stripe-react-native"],
    files: {
      "stripe.tsx": `import type { ReactElement } from "react"

export function StripeBootstrapProvider({ children }: { children: ReactElement }) {
  return children
}
`,
      "stripe.native.tsx": `import { StripeProvider } from "@stripe/stripe-react-native"
import type { ReactElement } from "react"

export function StripeBootstrapProvider({ children }: { children: ReactElement }) {
  return (
    <StripeProvider publishableKey={process.env.EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY ?? ""}>
      {children}
    </StripeProvider>
  )
}
`,
    },
  }
}

function supabase(): ClientModule {
  return {
    packages: [
      "@supabase/supabase-js",
      "@react-native-async-storage/async-storage",
      "react-native-url-polyfill",
    ],
    plugins: [],
    integratedBy: ["@supabase/supabase-js"],
    files: {
      "supabase.ts": `import "react-native-url-polyfill/auto"

import AsyncStorage from "@react-native-async-storage/async-storage"
import { createClient } from "@supabase/supabase-js"
import { Platform } from "react-native"

export const supabase = createClient(
  process.env.EXPO_PUBLIC_SUPABASE_URL ?? "",
  process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? "",
  {
    auth: {
      storage: Platform.OS === "web" ? undefined : AsyncStorage,
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: Platform.OS === "web",
    },
  },
)
`,
    },
  }
}

function algolia(): ClientModule {
  return {
    packages: ["algoliasearch"],
    plugins: [],
    integratedBy: ["algoliasearch"],
    files: {
      "algolia.ts": `import { liteClient } from "algoliasearch/lite"

export const algolia = liteClient(
  process.env.EXPO_PUBLIC_ALGOLIA_APP_ID ?? "",
  process.env.EXPO_PUBLIC_ALGOLIA_SEARCH_KEY ?? "",
)
export const algoliaIndexName = process.env.EXPO_PUBLIC_ALGOLIA_INDEX_NAME ?? ""
`,
    },
  }
}

function betterstack(): ClientModule {
  return {
    packages: [],
    plugins: [],
    integratedBy: ["@logtail/react-native"],
    files: {
      "betterstack.ts": `export async function logToBetterStack(
  message: string,
  context: Record<string, unknown> = {},
): Promise<void> {
  const url = process.env.EXPO_PUBLIC_BETTER_STACK_INGESTING_URL
  const token = process.env.EXPO_PUBLIC_BETTER_STACK_SOURCE_TOKEN
  if (!url || !token) {
    return
  }
  await fetch(url, {
    method: "POST",
    headers: { Authorization: \`Bearer \${token}\`, "Content-Type": "application/json" },
    body: JSON.stringify({ message, ...context }),
  })
}
`,
    },
  }
}

function betterAuth(): ClientModule {
  return {
    packages: ["better-auth", "@better-auth/expo", "expo-secure-store", "expo-network"],
    plugins: ["expo-secure-store"],
    integratedBy: ["@better-auth/expo"],
    files: {
      "auth-client.ts": `import { expoClient } from "@better-auth/expo/client"
import { createAuthClient } from "better-auth/react"
import * as SecureStore from "expo-secure-store"

export const authClient = createAuthClient({
  baseURL: process.env.EXPO_PUBLIC_BETTER_AUTH_URL,
  plugins: [expoClient({ storage: SecureStore })],
})
`,
    },
  }
}

function vercelAnalytics(config: unknown): ClientModule {
  const options = config as { analytics?: boolean; speedInsights?: boolean }
  const analytics = options.analytics !== false
  const speed = options.speedInsights !== false
  const imports = [
    analytics ? "import { inject } from \"@vercel/analytics\"" : "",
    speed ? "import { injectSpeedInsights } from \"@vercel/speed-insights\"" : "",
  ].filter(Boolean).join("\n")
  const calls = [
    analytics ? "    inject()" : "",
    speed ? "    injectSpeedInsights()" : "",
  ].filter(Boolean).join("\n")
  return {
    packages: [
      ...(analytics ? ["@vercel/analytics"] : []),
      ...(speed ? ["@vercel/speed-insights"] : []),
    ],
    plugins: [],
    integratedBy: ["@vercel/analytics", "@vercel/speed-insights"],
    files: {
      "vercel-insights.ts": "export function initVercelInsights(): void {}\n",
      "vercel-insights.web.ts": `${imports}

export function initVercelInsights(): void {
  if (typeof window !== "undefined") {
${calls}
  }
}
`,
    },
  }
}

const CLIENT_MODULES: Partial<Record<
  ServiceId,
  (dependencies: Record<string, string>, config: unknown) => ClientModule
>> = {
  sentry,
  posthog,
  clerk,
  stripe,
  supabase,
  algolia,
  betterstack,
  "better-auth": betterAuth,
  "vercel-analytics": (_dependencies, config) => vercelAnalytics(config),
}

/**
 * Returns the in-app module for a service, or undefined for server-only services.
 */
export function clientModuleFor(
  id: ServiceId,
  dependencies: Record<string, string>,
  config: unknown,
): ClientModule | undefined {
  return CLIENT_MODULES[id]?.(dependencies, config)
}

/**
 * Server SDKs installed next to the generated server helpers.
 */
export function serverPackagesFor(id: ServiceId, adapterPackages: string[]): string[] {
  const overrides: Partial<Record<ServiceId, string[]>> = {
    sentry: [],
    posthog: ["posthog-node"],
    clerk: [],
    stripe: ["stripe"],
    supabase: [],
    algolia: [],
    betterstack: [],
    "better-auth": ["better-auth", "@better-auth/expo", "pg", "@types/pg"],
    "vercel-analytics": [],
  }
  return overrides[id] ?? adapterPackages
}

/**
 * Composes every generated client module found in lib/bootstrap into one wrapper.
 *
 * @param modules - File names present in the bootstrap directory.
 */
export function buildProvidersSource(modules: Set<string>): string {
  const providers = [
    { file: "clerk.tsx", name: "ClerkBootstrapProvider", from: "./clerk" },
    { file: "posthog.tsx", name: "PostHogBootstrapProvider", from: "./posthog" },
    { file: "stripe.tsx", name: "StripeBootstrapProvider", from: "./stripe" },
  ].filter((provider) => modules.has(provider.file))
  const hasSentry = modules.has("sentry.ts")
  const hasInsights = modules.has("vercel-insights.ts")
  const hasChecks = modules.has("startup-checks.ts")
  const imports = [
    "import type { ComponentType } from \"react\"",
    ...providers.map((provider) => `import { ${provider.name} } from "${provider.from}"`),
    hasSentry ? "import { initSentry, wrapWithSentry } from \"./sentry\"" : "",
    hasChecks ? "import { runStartupChecks } from \"./startup-checks\"" : "",
    hasInsights ? "import { initVercelInsights } from \"./vercel-insights\"" : "",
  ].filter(Boolean)
  const boot = [
    hasSentry ? "initSentry()" : "",
    hasInsights ? "initVercelInsights()" : "",
    hasChecks ? "void runStartupChecks()" : "",
  ].filter(Boolean)
  const tree = providers.reduceRight(
    (inner, provider) => `<${provider.name}>${inner}</${provider.name}>`,
    "<Root {...props} />",
  )
  const wrapped = providers.length > 0 ? tree : "<Root {...props} />"
  const result = hasSentry ? "wrapWithSentry(Wrapped)" : "Wrapped"
  return `${imports.join("\n")}
${boot.length > 0 ? `\n${boot.join("\n")}\n` : ""}
export function withBootstrap(Root: ComponentType<Record<string, unknown>>) {
  function Wrapped(props: Record<string, unknown>) {
    return ${wrapped}
  }
  return ${result}
}
`
}

/**
 * Builds the in-app startup check. It names each variable literally because Expo
 * only inlines direct process.env.EXPO_PUBLIC_* references.
 */
export function buildClientChecksSource(keys: string[]): string {
  const rows = keys.map((key) => `  ["${key}", process.env.${key}],`).join("\n")
  return `const publicEnv: Array<[string, string | undefined]> = [
${rows}
]

function mask(value: string): string {
  return value.length <= 8 ? "****" : \`\${value.slice(0, 4)}...\${value.slice(-4)}\`
}

export async function runStartupChecks(): Promise<void> {
  if (process.env.EXPO_PUBLIC_SKIP_STARTUP_CHECKS === "1") {
    return
  }
  for (const [name, value] of publicEnv) {
    if (!value) {
      console.error(\`[startup] \${name}: missing\`)
      continue
    }
    console.log(\`[startup] \${name}: \${mask(value)}\`)
    if (name.endsWith("_URL") || name.endsWith("_HOST")) {
      try {
        await fetch(value, { method: "HEAD" })
        console.log(\`[startup] \${name}: reachable\`)
      } catch {
        console.error(\`[startup] \${name}: unreachable\`)
      }
    }
  }
}
`
}

/**
 * Builds the platform lab screen listing every supported service, using only
 * React Native primitives.
 *
 * @param services - Every service id with the public variables it would set.
 */
export function buildPlatformLabSource(services: Array<{ id: string; keys: string[] }>): string {
  const rows = services.map(({ id, keys }) => {
    const values = keys.map((key) => `process.env.${key}`).join(", ")
    return `  { id: "${id}", values: [${values}] as Array<string | undefined> },`
  }).join("\n")
  return `import { ScrollView, Text, View } from "react-native"

const platforms = [
${rows}
]

function status(values: Array<string | undefined>): string {
  if (values.length === 0) {
    return "server side: see the server startup checks"
  }
  return values.every(Boolean) ? "configured" : "not configured"
}

export default function PlatformLab() {
  return (
    <ScrollView contentContainerStyle={{ padding: 24, gap: 12 }}>
      <Text style={{ fontSize: 22, fontWeight: "600" }}>Platform lab</Text>
      {platforms.map((platform) => (
        <View key={platform.id}>
          <Text style={{ fontWeight: "600" }}>{platform.id}</Text>
          <Text>{status(platform.values)}</Text>
        </View>
      ))}
    </ScrollView>
  )
}
`
}

/**
 * Public variables shown per service on the platform lab screen.
 */
export const PUBLIC_KEYS: Record<ServiceId, string[]> = {
  sentry: ["EXPO_PUBLIC_SENTRY_DSN"],
  posthog: ["EXPO_PUBLIC_POSTHOG_KEY"],
  resend: [],
  brevo: [],
  ses: [],
  twilio: [],
  telnyx: [],
  betterstack: ["EXPO_PUBLIC_BETTER_STACK_SOURCE_TOKEN", "EXPO_PUBLIC_BETTER_STACK_INGESTING_URL"],
  turso: [],
  grafana: [],
  newrelic: [],
  otlp: [],
  clerk: ["EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY"],
  stripe: ["EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY"],
  neon: [],
  supabase: ["EXPO_PUBLIC_SUPABASE_URL", "EXPO_PUBLIC_SUPABASE_ANON_KEY"],
  upstash: [],
  "better-auth": ["EXPO_PUBLIC_BETTER_AUTH_URL"],
  datadog: [],
  r2: [],
  s3: [],
  "vercel-analytics": [],
  algolia: [
    "EXPO_PUBLIC_ALGOLIA_APP_ID",
    "EXPO_PUBLIC_ALGOLIA_SEARCH_KEY",
    "EXPO_PUBLIC_ALGOLIA_INDEX_NAME",
  ],
}
