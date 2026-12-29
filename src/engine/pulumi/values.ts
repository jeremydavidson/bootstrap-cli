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
  const publicValues = new Set(
    Object.entries(env).filter(([name]) => PUBLIC_PREFIX.test(name)).map(([, value]) => value),
  )
  const values = new Map<string, PulumiValue>()
  for (const [name, value] of Object.entries(env)) {
    if (!value || SKIPPED.test(name)) {
      continue
    }
    const key = toConfigKey(name)
    const plain = PUBLIC_PREFIX.test(name)
      || publicValues.has(value)
      || (PLAIN_SUFFIX.test(name) && !ALWAYS_SECRET.test(name) && !/\/\/[^/]*@/.test(value))
    const existing = values.get(key)
    if (existing) {
      existing.envNames.push(name)
      existing.secret = existing.secret && !plain
      continue
    }
    values.set(key, { key, envNames: [name], value, secret: !plain })
  }
  return [...values.values()].sort((a, b) => a.key.localeCompare(b.key))
}
