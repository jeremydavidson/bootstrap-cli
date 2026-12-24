/**
 * Builds the TypeScript source for app/api/platform-lab/route.ts.
 *
 * @returns File contents for the platform-lab API route.
 */
export function buildTestHarnessApiSource(): string {
  return `export const dynamic = "force-dynamic"

interface PlatformStatus {
  configured: boolean
  missing: string[]
}

interface ProofBody {
  platform?: unknown
  action?: unknown
  to?: unknown
}

function readEnv(name: string): string {
  return (process.env[name] ?? "").trim()
}

function firstEnv(names: string[]): string {
  for (const name of names) {
    const value = readEnv(name)
    if (value) {
      return value
    }
  }
  return ""
}

function missingOf(requiredAny: string[], requiredAll: string[]): string[] {
  const missingAll = requiredAll.filter((name) => !readEnv(name))
  const anyOk = requiredAny.length === 0 || requiredAny.some((name) => Boolean(readEnv(name)))
  const missingAny = anyOk ? [] : requiredAny
  return [...new Set([...missingAll, ...missingAny])]
}

function isEmail(value: string): boolean {
  const at = value.indexOf("@")
  const dot = value.lastIndexOf(".")
  return at > 0 && dot > at + 1 && dot < value.length - 1 && !value.includes(" ")
}

function isE164(value: string): boolean {
  return /^\\+[1-9]\\d{7,14}$/.test(value)
}

function jsonError(detail: string, status: number, extra?: Record<string, unknown>) {
  return Response.json({ ok: false, detail, ...extra }, { status })
}

function sentryEnvelopeUrl(dsn: string): string {
  const parsed = new URL(dsn)
  const projectId = parsed.pathname.replace(/^\\//, "").replace(/\\/$/, "")
  if (!parsed.username || !projectId) {
    throw new Error("Sentry DSN is missing a public key or project id")
  }
  return parsed.protocol + "//" + parsed.host + "/api/" + projectId + "/envelope/"
}

function posthogCaptureUrl(host: string): string {
  const trimmed = host.replace(/\\/$/, "")
  if (trimmed === "https://us.posthog.com" || trimmed === "https://app.posthog.com") {
    return "https://us.i.posthog.com/i/v0/e/"
  }
  if (trimmed === "https://eu.posthog.com") {
    return "https://eu.i.posthog.com/i/v0/e/"
  }
  return trimmed + "/i/v0/e/"
}

function tursoHttpUrl(databaseUrl: string): string {
  if (databaseUrl.startsWith("libsql://")) {
    return "https://" + databaseUrl.slice("libsql://".length)
  }
  return databaseUrl.replace(/\\/$/, "")
}

function parseOtlpHeaders(raw: string): Record<string, string> {
  const headers: Record<string, string> = {}
  for (const part of raw.split(",")) {
    const index = part.indexOf("=")
    if (index <= 0) {
      continue
    }
    const key = part.slice(0, index).trim()
    const value = decodeURIComponent(part.slice(index + 1).trim())
    if (key.length > 0) {
      headers[key] = value
    }
  }
  return headers
}

function otlpSignalUrl(endpoint: string, signal: "traces" | "logs" | "metrics"): string {
  const trimmed = endpoint.replace(/\\/$/, "")
  const suffix = "/v1/" + signal
  if (trimmed.endsWith(suffix)) {
    return trimmed
  }
  return trimmed + suffix
}

function unixNanoNow(offsetMs = 0): string {
  return String(BigInt(Date.now() + offsetMs) * BigInt(1000000))
}

function randomHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")
}

function otlpResource(serviceName: string) {
  return {
    attributes: [
      { key: "service.name", value: { stringValue: serviceName } },
      { key: "telemetry.sdk.language", value: { stringValue: "nodejs" } },
    ],
  }
}

function otlpJsonTrace(name: string, serviceName: string): string {
  const startNs = unixNanoNow()
  const endNs = unixNanoNow(12)
  return JSON.stringify({
    resourceSpans: [{
      resource: otlpResource(serviceName),
      scopeSpans: [{
        scope: { name: "platform-lab" },
        spans: [{
          traceId: randomHex(16),
          spanId: randomHex(8),
          name,
          kind: 2,
          startTimeUnixNano: startNs,
          endTimeUnixNano: endNs,
          attributes: [
            { key: "proof", value: { stringValue: "platform-lab" } },
            { key: "http.request.method", value: { stringValue: "GET" } },
            { key: "http.route", value: { stringValue: "/platform-lab" } },
            { key: "http.response.status_code", value: { intValue: 200 } },
          ],
        }],
      }],
    }],
  })
}

function otlpJsonLog(body: string, serviceName: string): string {
  const timeNs = unixNanoNow()
  return JSON.stringify({
    resourceLogs: [{
      resource: otlpResource(serviceName),
      scopeLogs: [{
        scope: { name: "platform-lab" },
        logRecords: [{
          timeUnixNano: timeNs,
          observedTimeUnixNano: timeNs,
          severityNumber: 9,
          severityText: "INFO",
          body: { stringValue: body },
          attributes: [
            { key: "proof", value: { stringValue: "platform-lab" } },
          ],
        }],
      }],
    }],
  })
}

function otlpJsonMetric(serviceName: string): string {
  const startNs = unixNanoNow(-12)
  const timeNs = unixNanoNow()
  return JSON.stringify({
    resourceMetrics: [{
      resource: otlpResource(serviceName),
      scopeMetrics: [{
        scope: { name: "platform-lab" },
        metrics: [{
          name: "http.server.request.duration",
          unit: "s",
          histogram: {
            aggregationTemporality: 2,
            dataPoints: [{
              attributes: [
                { key: "proof", value: { stringValue: "platform-lab" } },
                { key: "http.request.method", value: { stringValue: "GET" } },
                { key: "http.route", value: { stringValue: "/platform-lab" } },
                { key: "http.response.status_code", value: { intValue: 200 } },
              ],
              startTimeUnixNano: startNs,
              timeUnixNano: timeNs,
              count: "1",
              sum: 0.012,
              bucketCounts: ["0", "1", "0", "0", "0"],
              explicitBounds: [0.005, 0.01, 0.025, 0.05],
            }],
          },
        }],
      }],
    }],
  })
}

function buildSentryEnvelope(dsn: string, message: string, surface: string): string {
  const eventId = crypto.randomUUID().replace(/-/g, "")
  const header = JSON.stringify({
    event_id: eventId,
    sent_at: new Date().toISOString(),
    dsn,
    sdk: { name: "bootstrap-cli-harness", version: "0.1.0" },
  })
  const itemHeader = JSON.stringify({
    type: "event",
    content_type: "application/json",
  })
  const payload = JSON.stringify({
    event_id: eventId,
    platform: surface === "client" ? "javascript" : "node",
    level: "error",
    message,
    tags: { proof: "platform-lab", surface },
    exception: { values: [{ type: "Error", value: message }] },
  })
  return header + "\\n" + itemHeader + "\\n" + payload
}

function platformStatus(): Record<string, PlatformStatus> {
  const specs: Array<{
    id: string
    requiredAny: string[]
    requiredAll: string[]
  }> = [
    {
      id: "sentry",
      requiredAny: ["SENTRY_DSN", "NEXT_PUBLIC_SENTRY_DSN"],
      requiredAll: [],
    },
    {
      id: "posthog",
      requiredAny: ["POSTHOG_API_KEY", "NEXT_PUBLIC_POSTHOG_KEY"],
      requiredAll: [],
    },
    {
      id: "resend",
      requiredAny: [],
      requiredAll: ["RESEND_API_KEY", "RESEND_DOMAIN"],
    },
    {
      id: "brevo",
      requiredAny: [],
      requiredAll: ["BREVO_API_KEY", "BREVO_FROM_EMAIL"],
    },
    {
      id: "ses",
      requiredAny: [],
      requiredAll: ["SES_FROM_EMAIL", "AWS_REGION"],
    },
    {
      id: "twilio",
      requiredAny: [],
      requiredAll: [
        "TWILIO_ACCOUNT_SID",
        "TWILIO_AUTH_TOKEN",
        "TWILIO_PHONE_NUMBER",
      ],
    },
    {
      id: "telnyx",
      requiredAny: [],
      requiredAll: ["TELNYX_API_KEY", "TELNYX_PHONE_NUMBER"],
    },
    {
      id: "betterstack",
      requiredAny: [],
      requiredAll: [
        "NEXT_PUBLIC_BETTER_STACK_SOURCE_TOKEN",
        "NEXT_PUBLIC_BETTER_STACK_INGESTING_URL",
      ],
    },
    {
      id: "turso",
      requiredAny: [],
      requiredAll: ["TURSO_DATABASE_URL", "TURSO_AUTH_TOKEN"],
    },
    {
      id: "grafana",
      requiredAny: [],
      requiredAll: ["GRAFANA_OTLP_ENDPOINT", "GRAFANA_OTLP_HEADERS"],
    },
    {
      id: "newrelic",
      requiredAny: ["NEW_RELIC_OTLP_HEADERS", "NEW_RELIC_LICENSE_KEY"],
      requiredAll: ["NEW_RELIC_OTLP_ENDPOINT"],
    },
    {
      id: "clerk",
      requiredAny: [],
      requiredAll: ["NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "CLERK_SECRET_KEY"],
    },
  ]

  const result: Record<string, PlatformStatus> = {}
  for (const spec of specs) {
    const missing = missingOf(spec.requiredAny, spec.requiredAll)
    result[spec.id] = { configured: missing.length === 0, missing }
  }
  return result
}

async function postJson(
  url: string,
  init: RequestInit,
): Promise<{ ok: boolean; status: number; text: string }> {
  const response = await fetch(url, init)
  const text = await response.text()
  return { ok: response.ok, status: response.status, text }
}

async function handleSentry(action: string): Promise<Response> {
  const dsn = firstEnv(["SENTRY_DSN", "NEXT_PUBLIC_SENTRY_DSN"])
  if (!dsn) {
    return jsonError("Not configured: SENTRY_DSN is not set", 412, {
      missing: ["SENTRY_DSN", "NEXT_PUBLIC_SENTRY_DSN"],
    })
  }
  const surface = action === "capture-client" ? "client" : "server"
  const message =
    surface === "client"
      ? "Synthetic Sentry client proof"
      : "Synthetic Sentry server proof"
  const result = await postJson(sentryEnvelopeUrl(dsn), {
    method: "POST",
    headers: { "Content-Type": "application/x-sentry-envelope" },
    body: buildSentryEnvelope(dsn, message, surface),
  })
  if (!result.ok) {
    return jsonError("Sentry ingest HTTP " + String(result.status), 502)
  }
  return Response.json({ ok: true, detail: "Captured " + surface + " event" })
}

async function handlePosthog(action: string): Promise<Response> {
  const apiKey = firstEnv(["POSTHOG_API_KEY", "NEXT_PUBLIC_POSTHOG_KEY"])
  const host = firstEnv(["POSTHOG_HOST", "NEXT_PUBLIC_POSTHOG_HOST"])
    || "https://us.i.posthog.com"
  if (!apiKey) {
    return jsonError("Not configured: POSTHOG_API_KEY is not set", 412, {
      missing: ["POSTHOG_API_KEY", "NEXT_PUBLIC_POSTHOG_KEY"],
    })
  }
  const surface = action === "capture-client" ? "client" : "server"
  const result = await postJson(posthogCaptureUrl(host), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      api_key: apiKey,
      event: "synthetic_proof",
      distinct_id: "platform-lab-" + surface,
      properties: { surface, proof: "platform-lab" },
    }),
  })
  if (!result.ok) {
    return jsonError("PostHog capture HTTP " + String(result.status), 502)
  }
  return Response.json({
    ok: true,
    detail: "Captured synthetic_proof from " + surface,
  })
}

async function handleResend(to: string): Promise<Response> {
  const apiKey = readEnv("RESEND_API_KEY")
  const domain = readEnv("RESEND_DOMAIN")
  const missing = [!apiKey ? "RESEND_API_KEY" : "", !domain ? "RESEND_DOMAIN" : ""].filter(Boolean)
  if (missing.length > 0) {
    return jsonError("Not configured: " + missing.join(", ") + " is not set", 412, { missing })
  }
  if (!isEmail(to)) {
    return jsonError("Enter a valid email address", 400)
  }
  const result = await postJson("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + apiKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: "hello@" + domain,
      to: [to],
      subject: "Platform lab proof",
      html: "<p>This message was sent from the platform-lab Resend proof page.</p>",
    }),
  })
  if (!result.ok) {
    return jsonError(result.text.slice(0, 280) || "Resend send failed", 502)
  }
  return Response.json({ ok: true, detail: "Queued transactional email via Resend" })
}

async function handleBrevo(to: string): Promise<Response> {
  const apiKey = readEnv("BREVO_API_KEY")
  const fromEmail = readEnv("BREVO_FROM_EMAIL")
  const missing = [
    !apiKey ? "BREVO_API_KEY" : "",
    !fromEmail ? "BREVO_FROM_EMAIL" : "",
  ].filter(Boolean)
  if (missing.length > 0) {
    return jsonError("Not configured: " + missing.join(", ") + " is not set", 412, { missing })
  }
  if (!isEmail(to)) {
    return jsonError("Enter a valid email address", 400)
  }
  const result = await postJson("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: {
      "api-key": apiKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      sender: {
        name: readEnv("BREVO_FROM_NAME") || "Bootstrap",
        email: fromEmail,
      },
      to: [{ email: to }],
      subject: "Platform lab proof",
      htmlContent:
        "<p>This message was sent from the platform-lab Brevo proof page.</p>",
    }),
  })
  if (!result.ok) {
    return jsonError(result.text.slice(0, 280) || "Brevo send failed", 502)
  }
  return Response.json({ ok: true, detail: "Queued transactional email via Brevo" })
}

function toHex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
}

async function hmacSha256(
  key: ArrayBuffer | Uint8Array | string,
  data: string,
): Promise<ArrayBuffer> {
  const keyBytes =
    typeof key === "string"
      ? new TextEncoder().encode(key)
      : key instanceof Uint8Array
        ? key
        : new Uint8Array(key)
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  )
  return crypto.subtle.sign("HMAC", cryptoKey, new TextEncoder().encode(data))
}

async function sha256Hex(data: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(data),
  )
  return toHex(digest)
}

async function signSesRequest(options: {
  region: string
  accessKeyId: string
  secretAccessKey: string
  sessionToken?: string
  body: string
}): Promise<Record<string, string>> {
  const service = "ses"
  const method = "POST"
  const host = "email." + options.region + ".amazonaws.com"
  const amzDate = new Date().toISOString().replace(/[:-]|\\.\\d{3}/g, "")
  const dateStamp = amzDate.slice(0, 8)
  const payloadHash = await sha256Hex(options.body)
  const canonicalHeaders =
    "content-type:application/x-www-form-urlencoded\\n"
    + "host:" + host + "\\n"
    + "x-amz-date:" + amzDate + "\\n"
    + (options.sessionToken
      ? "x-amz-security-token:" + options.sessionToken + "\\n"
      : "")
  const signedHeaders = options.sessionToken
    ? "content-type;host;x-amz-date;x-amz-security-token"
    : "content-type;host;x-amz-date"
  const canonicalRequest = [
    method,
    "/",
    "",
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\\n")
  const credentialScope =
    dateStamp + "/" + options.region + "/" + service + "/aws4_request"
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    await sha256Hex(canonicalRequest),
  ].join("\\n")
  const kDate = await hmacSha256("AWS4" + options.secretAccessKey, dateStamp)
  const kRegion = await hmacSha256(kDate, options.region)
  const kService = await hmacSha256(kRegion, service)
  const kSigning = await hmacSha256(kService, "aws4_request")
  const signature = toHex(await hmacSha256(kSigning, stringToSign))
  const headers: Record<string, string> = {
    "Content-Type": "application/x-www-form-urlencoded",
    Host: host,
    "X-Amz-Date": amzDate,
    Authorization:
      "AWS4-HMAC-SHA256 Credential="
      + options.accessKeyId
      + "/"
      + credentialScope
      + ", SignedHeaders="
      + signedHeaders
      + ", Signature="
      + signature,
  }
  if (options.sessionToken) {
    headers["X-Amz-Security-Token"] = options.sessionToken
  }
  return headers
}

async function handleSes(to: string): Promise<Response> {
  const fromEmail = readEnv("SES_FROM_EMAIL")
  const region = readEnv("SES_REGION") || readEnv("AWS_REGION")
  const accessKeyId = readEnv("AWS_ACCESS_KEY_ID")
  const secretAccessKey = readEnv("AWS_SECRET_ACCESS_KEY")
  const sessionToken = readEnv("AWS_SESSION_TOKEN")
  const authMode = readEnv("SES_APP_AUTH_MODE") || "accessKey"
  const missing = [
    !fromEmail ? "SES_FROM_EMAIL" : "",
    !region ? "AWS_REGION" : "",
  ].filter(Boolean)
  if (missing.length > 0) {
    return jsonError("Not configured: " + missing.join(", ") + " is not set", 412, { missing })
  }
  if (authMode !== "accessKey" || !accessKeyId || !secretAccessKey) {
    return jsonError(
      "Platform-lab SES send requires SES_APP_AUTH_MODE=accessKey with AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY",
      412,
      {
        missing: ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"],
      },
    )
  }
  if (!isEmail(to)) {
    return jsonError("Enter a valid email address", 400)
  }
  const fromName = readEnv("SES_FROM_NAME") || "Bootstrap"
  const source = fromName ? fromName + " <" + fromEmail + ">" : fromEmail
  const body = new URLSearchParams({
    Action: "SendEmail",
    Version: "2010-12-01",
    Source: source,
    "Destination.ToAddresses.member.1": to,
    "Message.Subject.Data": "Platform lab proof",
    "Message.Subject.Charset": "UTF-8",
    "Message.Body.Html.Data":
      "<p>This message was sent from the platform-lab Amazon SES proof page.</p>",
    "Message.Body.Html.Charset": "UTF-8",
  }).toString()
  const headers = await signSesRequest({
    region,
    accessKeyId,
    secretAccessKey,
    sessionToken: sessionToken || undefined,
    body,
  })
  const result = await postJson("https://email." + region + ".amazonaws.com/", {
    method: "POST",
    headers,
    body,
  })
  if (!result.ok) {
    return jsonError(result.text.slice(0, 280) || "SES send failed", 502)
  }
  return Response.json({ ok: true, detail: "Queued transactional email via Amazon SES" })
}

async function handleTwilio(to: string): Promise<Response> {
  const accountSid = readEnv("TWILIO_ACCOUNT_SID")
  const authToken = readEnv("TWILIO_AUTH_TOKEN")
  const from = readEnv("TWILIO_PHONE_NUMBER")
  const missing = [
    !accountSid ? "TWILIO_ACCOUNT_SID" : "",
    !authToken ? "TWILIO_AUTH_TOKEN" : "",
    !from ? "TWILIO_PHONE_NUMBER" : "",
  ].filter(Boolean)
  if (missing.length > 0) {
    return jsonError("Not configured: " + missing.join(", ") + " is not set", 412, { missing })
  }
  if (!isE164(to)) {
    return jsonError("Enter an E.164 phone number like +15551234567", 400)
  }
  const basic = Buffer.from(accountSid + ":" + authToken).toString("base64")
  const body = new URLSearchParams({
    From: from,
    To: to,
    Body: "Platform lab proof from Twilio",
  }).toString()
  const result = await postJson(
    "https://api.twilio.com/2010-04-01/Accounts/" + accountSid + "/Messages.json",
    {
      method: "POST",
      headers: {
        Authorization: "Basic " + basic,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body,
    },
  )
  if (!result.ok) {
    return jsonError(result.text.slice(0, 280) || "Twilio send failed", 502)
  }
  return Response.json({ ok: true, detail: "Queued SMS via Twilio" })
}

async function handleTelnyx(to: string): Promise<Response> {
  const apiKey = readEnv("TELNYX_API_KEY")
  const from = readEnv("TELNYX_PHONE_NUMBER")
  const messagingProfileId = readEnv("TELNYX_MESSAGING_PROFILE_ID")
  const missing = [
    !apiKey ? "TELNYX_API_KEY" : "",
    !from ? "TELNYX_PHONE_NUMBER" : "",
  ].filter(Boolean)
  if (missing.length > 0) {
    return jsonError("Not configured: " + missing.join(", ") + " is not set", 412, { missing })
  }
  if (!isE164(to)) {
    return jsonError("Enter an E.164 phone number like +15551234567", 400)
  }
  const payload: Record<string, string> = {
    from,
    to,
    text: "Platform lab proof from Telnyx",
  }
  if (messagingProfileId) {
    payload.messaging_profile_id = messagingProfileId
  }
  const result = await postJson("https://api.telnyx.com/v2/messages", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + apiKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  })
  if (!result.ok) {
    return jsonError(result.text.slice(0, 280) || "Telnyx send failed", 502)
  }
  return Response.json({ ok: true, detail: "Queued SMS via Telnyx" })
}

async function handleBetterStack(action: string): Promise<Response> {
  const token = readEnv("NEXT_PUBLIC_BETTER_STACK_SOURCE_TOKEN")
  const ingesting = readEnv("NEXT_PUBLIC_BETTER_STACK_INGESTING_URL")
  const missing = [
    !token ? "NEXT_PUBLIC_BETTER_STACK_SOURCE_TOKEN" : "",
    !ingesting ? "NEXT_PUBLIC_BETTER_STACK_INGESTING_URL" : "",
  ].filter(Boolean)
  if (missing.length > 0) {
    return jsonError("Not configured: " + missing.join(", ") + " is not set", 412, { missing })
  }
  const lines =
    action === "capture-client"
      ? [{ message: "Synthetic Better Stack client proof", level: "error" }]
      : [
        { message: "Synthetic Better Stack proof", level: "info" },
        { message: "Synthetic Better Stack proof error", level: "error" },
      ]
  for (const line of lines) {
    const result = await postJson(ingesting, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        dt: new Date().toISOString(),
        message: line.message,
        level: line.level,
        proof: "platform-lab",
        surface: action === "capture-client" ? "client" : "server",
      }),
    })
    if (!result.ok) {
      return jsonError("Better Stack ingest HTTP " + String(result.status), 502)
    }
  }
  return Response.json({
    ok: true,
    detail:
      action === "capture-client"
        ? "Posted client error log to Better Stack"
        : "Flushed info + error logs to Better Stack",
  })
}

async function handleTurso(): Promise<Response> {
  const databaseUrl = readEnv("TURSO_DATABASE_URL")
  const authToken = readEnv("TURSO_AUTH_TOKEN")
  const missing = [
    !databaseUrl ? "TURSO_DATABASE_URL" : "",
    !authToken ? "TURSO_AUTH_TOKEN" : "",
  ].filter(Boolean)
  if (missing.length > 0) {
    return jsonError("Not configured: " + missing.join(", ") + " is not set", 412, { missing })
  }
  const result = await postJson(tursoHttpUrl(databaseUrl) + "/v2/pipeline", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + authToken,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      requests: [{ type: "execute", stmt: { sql: "SELECT 1" } }],
    }),
  })
  if (!result.ok) {
    return jsonError(result.text.slice(0, 280) || "Turso query failed", 502)
  }
  return Response.json({ ok: true, detail: "SELECT 1 succeeded" })
}

async function handleOtlp(
  platform: "grafana" | "newrelic",
  endpoint: string,
  headersRaw: string,
  missing: string[],
  action: string,
  spanName: string,
): Promise<Response> {
  if (missing.length > 0) {
    return jsonError("Not configured: " + missing.join(", ") + " is not set", 412, { missing })
  }
  const serviceName = readEnv("OTEL_SERVICE_NAME") || "next-app"
  const signal = action === "send-log"
    ? "logs"
    : action === "send-metric"
      ? "metrics"
      : "traces"
  const body = signal === "logs"
    ? otlpJsonLog(spanName, serviceName)
    : signal === "metrics"
      ? otlpJsonMetric(serviceName)
      : otlpJsonTrace(spanName, serviceName)
  const result = await postJson(otlpSignalUrl(endpoint, signal), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...parseOtlpHeaders(headersRaw),
    },
    body,
  })
  if (!result.ok) {
    return jsonError(
      platform === "grafana"
        ? result.text.slice(0, 280) || "Grafana OTLP ingest failed"
        : result.text.slice(0, 280) || "New Relic OTLP ingest failed",
      502,
    )
  }
  const label = signal === "logs" ? "log" : signal === "metrics" ? "metric" : "span"
  return Response.json({
    ok: true,
    detail: platform === "grafana"
      ? "Queued OTLP " + label + " to Grafana Cloud"
      : "Queued OTLP " + label + " to New Relic",
  })
}

async function handleGrafana(action: string): Promise<Response> {
  const endpoint = readEnv("GRAFANA_OTLP_ENDPOINT")
  const headersRaw = readEnv("GRAFANA_OTLP_HEADERS")
  const missing = [
    !endpoint ? "GRAFANA_OTLP_ENDPOINT" : "",
    !headersRaw ? "GRAFANA_OTLP_HEADERS" : "",
  ].filter(Boolean)
  return handleOtlp(
    "grafana",
    endpoint,
    headersRaw,
    missing,
    action,
    "Synthetic Grafana Cloud proof",
  )
}

async function handleNewRelic(action: string): Promise<Response> {
  const endpoint = readEnv("NEW_RELIC_OTLP_ENDPOINT")
  const headersRaw = readEnv("NEW_RELIC_OTLP_HEADERS")
    || (readEnv("NEW_RELIC_LICENSE_KEY")
      ? "api-key=" + encodeURIComponent(readEnv("NEW_RELIC_LICENSE_KEY"))
      : "")
  const missing = [
    !endpoint ? "NEW_RELIC_OTLP_ENDPOINT" : "",
    !headersRaw ? "NEW_RELIC_OTLP_HEADERS" : "",
  ].filter(Boolean)
  return handleOtlp(
    "newrelic",
    endpoint,
    headersRaw,
    missing,
    action,
    "Synthetic New Relic proof",
  )
}

async function handleClerk(): Promise<Response> {
  const publishableKey = readEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY")
  const secretKey = readEnv("CLERK_SECRET_KEY")
  const missing = [
    !publishableKey ? "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY" : "",
    !secretKey ? "CLERK_SECRET_KEY" : "",
  ].filter(Boolean)
  if (missing.length > 0) {
    return jsonError("Not configured: " + missing.join(", ") + " is not set", 412, { missing })
  }
  const result = await postJson("https://api.clerk.com/v1/instance", {
    headers: { Authorization: "Bearer " + secretKey },
  })
  if (!result.ok) {
    return jsonError(result.text.slice(0, 280) || "Clerk instance lookup failed", 502)
  }
  return Response.json({
    ok: true,
    detail: "Verified Clerk instance API access",
  })
}

/**
 * Returns configured/missing env keys for every platform. Never returns secret values.
 */
export async function GET(): Promise<Response> {
  return Response.json({ platforms: platformStatus() })
}

/**
 * Runs a synthetic proof against one vendor HTTP API.
 */
export async function POST(request: Request): Promise<Response> {
  let body: ProofBody
  try {
    body = (await request.json()) as ProofBody
  } catch {
    return jsonError("Expected JSON body", 400)
  }

  const platform = typeof body.platform === "string" ? body.platform : ""
  const action = typeof body.action === "string" ? body.action : ""
  const to = typeof body.to === "string" ? body.to.trim() : ""

  try {
    if (platform === "sentry") {
      return await handleSentry(action)
    }
    if (platform === "posthog") {
      return await handlePosthog(action)
    }
    if (platform === "resend") {
      return await handleResend(to)
    }
    if (platform === "brevo") {
      return await handleBrevo(to)
    }
    if (platform === "ses") {
      return await handleSes(to)
    }
    if (platform === "twilio") {
      return await handleTwilio(to)
    }
    if (platform === "telnyx") {
      return await handleTelnyx(to)
    }
    if (platform === "betterstack") {
      return await handleBetterStack(action)
    }
    if (platform === "turso") {
      return await handleTurso()
    }
    if (platform === "grafana") {
      return await handleGrafana(action)
    }
    if (platform === "newrelic") {
      return await handleNewRelic(action)
    }
    if (platform === "clerk") {
      return await handleClerk()
    }
    return jsonError("Unknown platform", 400)
  } catch (error) {
    return jsonError(error instanceof Error ? error.message : "Proof failed", 502)
  }
}
`
}
