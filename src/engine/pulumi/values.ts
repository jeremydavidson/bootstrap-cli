/**
 * One provisioned value destined for Pulumi stack config.
 */
export interface PulumiValue {
  key: string
  envNames: string[]
  value: string
  secret: boolean
}

const PUBLIC_PREFIX = /^(NEXT_PUBLIC_|EXPO_PUBLIC_)/

const SKIPPED = /^(AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY|AWS_SESSION_TOKEN|AWS_PROFILE|AWS_REGION)$|_AUTH_MODE$/

const PLAIN_SUFFIX = /_(REGION|DOMAIN|HOST|SLUG|FROM_EMAIL|FROM_NAME|BUCKET_NAME|SERVICE_NAME|PHONE_NUMBER|ENDPOINT|URL|SITE|PROTOCOL|ENABLED|ACCOUNT_ID|PROJECT_ID|PRODUCT_ID|PRICE_ID)$/

const ALWAYS_SECRET = /DATABASE|CONNECTION|SECRET|PASSWORD|HEADERS/

const PUBLIC_ALIASES: Record<string, string> = {
  SENTRY_DSN: "NEXT_PUBLIC_SENTRY_DSN",
  POSTHOG_API_KEY: "NEXT_PUBLIC_POSTHOG_KEY",
  POSTHOG_HOST: "NEXT_PUBLIC_POSTHOG_HOST",
}

/**
 * Rejects URLs that can carry a credential: userinfo, a query, a fragment, or a
 * long path segment such as a heartbeat or webhook token.
 */
function mayCarryToken(value: string): boolean {
  if (!value.includes("://")) {
    return false
  }
  try {
    const url = new URL(value)
    return Boolean(url.username || url.password || url.search || url.hash)
      || url.pathname.split("/").some((segment) => segment.length > 15)
  } catch {
    return true
  }
}

function isPlain(name: string, value: string, env: Record<string, string>): boolean {
  if (PUBLIC_PREFIX.test(name)) {
    return true
  }
  const alias = PUBLIC_ALIASES[name]
  if (alias && env[alias] === value) {
    return true
  }
  return PLAIN_SUFFIX.test(name) && !ALWAYS_SECRET.test(name) && !mayCarryToken(value)
}

/**
 * Turns an env name into the camelCase key used in stack config.
 */
export function toConfigKey(envName: string): string {
  return envName
    .replace(PUBLIC_PREFIX, "")
    .toLowerCase()
    .replace(/_+([a-z0-9])/g, (_match, letter: string) => letter.toUpperCase())
}

/**
 * Groups env values by stack config key and decides which must be encrypted.
 * Anything not recognisably public or harmless is a secret. AWS credentials and
 * region are left out because the runtime supplies them.
 *
 * @param env - Env values the adapters would write.
 */
export function toPulumiValues(env: Record<string, string>): PulumiValue[] {
  const values = new Map<string, PulumiValue>()
  for (const [name, value] of Object.entries(env)) {
    if (!value || SKIPPED.test(name)) {
      continue
    }
    const bare = name.replace(PUBLIC_PREFIX, "")
    const clashes = bare !== name && env[bare] !== undefined && env[bare] !== value
    const key = toConfigKey(clashes ? `PUBLIC_${bare}` : name)
    const secret = !isPlain(name, value, env)
    const existing = values.get(key)
    if (existing) {
      existing.envNames.push(name)
      existing.secret = existing.secret || secret
      continue
    }
    values.set(key, { key, envNames: [name], value, secret })
  }
  return [...values.values()].sort((a, b) => a.key.localeCompare(b.key))
}
