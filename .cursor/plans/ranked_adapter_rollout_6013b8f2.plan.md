---
name: Ranked adapter rollout
overview: Add eleven new Next.js adapters in the previously ranked order (R2 and S3 both, per your choice), each as its own conventional commit after the usual lint/typecheck/test gate.
todos:
  - id: clerk-adapter
    content: Add Clerk adapter, schema/registry/harness/docs, tests, commit
    status: completed
  - id: stripe-adapter
    content: Add Stripe adapter with test-mode keys, webhook inject, tests, commit
    status: completed
  - id: neon-adapter
    content: Add Neon Postgres adapter, connection env, SELECT 1 proof, tests, commit
    status: completed
  - id: supabase-adapter
    content: Add Supabase adapter (project + keys + SSR client), tests, commit
    status: completed
  - id: upstash-adapter
    content: Add Upstash Redis REST adapter, PING proof, tests, commit
    status: completed
  - id: better-auth-adapter
    content: Add Better Auth adapter using DATABASE_URL and generated secret, tests, commit
    status: completed
  - id: datadog-adapter
    content: Add Datadog OTLP adapter reusing shared OTel module, tests, commit
    status: completed
  - id: r2-adapter
    content: Add Cloudflare R2 bucket adapter reusing Cloudflare tokens, tests, commit
    status: completed
  - id: s3-adapter
    content: Add AWS S3 adapter with SES-style auth modes, tests, commit
    status: completed
  - id: vercel-analytics-adapter
    content: Add Vercel Analytics and Speed Insights inject adapter, tests, commit
    status: completed
  - id: algolia-adapter
    content: Add Algolia existing-app adapter, search key + index, tests, commit
    status: completed
  - id: docs-limitations
    content: Update README services list and drop the no-auth limitation
    status: completed
isProject: false
---

# Ranked adapter implementation

Implement each vendor as a `ServiceAdapter` using the existing contract in [`src/adapters/base.ts`](src/adapters/base.ts). Wire every new id through the same surfaces: [`src/config/schema.ts`](src/config/schema.ts), [`src/adapters/index.ts`](src/adapters/index.ts), [`src/index.ts`](src/index.ts) `TOKEN_HINTS`, [`src/engine/startup-checks.ts`](src/engine/startup-checks.ts), platform-lab harness files, tests with mocked HTTP, Mintlify docs, README, and [`bootstrap.config.example.json`](bootstrap.config.example.json).

Confirmed choices: Better Auth (not Auth.js), both Cloudflare R2 and AWS S3, Algolia (not Typesense).

One commit per adapter, in this order. Shared plumbing (new categories, harness SDK denylist) lands with the first adapter that needs it.

```mermaid
flowchart LR
  prompt[PromptAndToken] --> provision[ProvisionVendor]
  provision --> inject[InjectEnvAndClient]
  inject --> validate[SyntheticProof]
  validate --> report[PerServiceOutcome]
```

## Shared wiring per adapter

For each service id:

- Add Zod config + inferred type, `ServiceIdSchema` entry, `MasterTokensSchema` key, `ServicesConfigSchema` field
- New `src/adapters/<id>.adapter.ts` with TSDoc, registered in [`src/adapters/index.ts`](src/adapters/index.ts)
- Startup probe + harness page/API proof (harness stays fetch-only; extend `HARNESS_FORBIDDEN_IMPORT_RE`)
- Mocked unit/integration tests; never use realistic secret formats in fixtures
- `docs/services/<id>.mdx`, [`docs/docs.json`](docs/docs.json), [`docs/services/index.mdx`](docs/services/index.mdx)

Categories today are only `observability | email | sms | analytics | database | uptime`. Expand [`ServiceCategorySchema`](src/config/schema.ts) when needed: `auth`, `payments`, `cache`, `storage`, `search`.

## 1. Clerk (`clerk`, auth)

- Modes: `create` via Platform API (`POST /v1/platform/applications`) using a platform token, or `existing` with publishable + secret keys
- Fallback when no platform token: accountless create (`POST /v1/accountless_applications`) and surface `claim_url`
- Inject `@clerk/nextjs`: env `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`, `clerkMiddleware` in `middleware.ts`/`proxy.ts`, wrap root layout with `ClerkProvider`
- Validate: `GET https://api.clerk.com/v1/users?limit=1` with the secret key
- Token hint: Clerk secret or platform token depending on mode (`promptTokenBeforeOptions` for existing)

## 2. Stripe (`stripe`, payments)

- Master token: test-mode secret key (`sk_test_…`); do not persist live keys in examples
- Provision: optional test webhook endpoint when a public HTTPS URL is provided; otherwise skip create and inject handlers only
- Inject `stripe`: `STRIPE_SECRET_KEY`, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`, `STRIPE_WEBHOOK_SECRET`, `lib/stripe.ts`, `app/api/stripe/webhook/route.ts` with signature verify
- Validate: `GET /v1/balance` in test mode (no real charges)

## 3. Neon (`neon`, database)

- Provision: `POST https://console.neon.tech/api/v2/projects`, wait for operations, store pooled + direct URIs
- Inject `@neondatabase/serverless` (or `pg`): `DATABASE_URL`, `DATABASE_URL_UNPOOLED`
- Validate: HTTP SQL `SELECT 1` against the Neon serverless endpoint, or skip if only TCP is available and document that

## 4. Supabase (`supabase`, database + auth)

- Provision: Management API `POST /v1/projects`, poll health, fetch publishable/secret keys (`reveal=true`)
- Inject `@supabase/supabase-js` and `@supabase/ssr`: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`
- Validate: `GET /auth/v1/health` or REST with the publishable key
- Generate `db_pass` at runtime; never write it to committed files

## 5. Upstash Redis (`upstash`, cache)

- Provision: `POST https://api.upstash.com/v2/redis/database` with email + API key (Basic auth)
- Inject `@upstash/redis`: `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`
- Validate: REST `PING`

## 6. Better Auth (`betterauth`, auth)

- Self-hosted; no vendor project to create
- Require a database URL already present or prompt for `DATABASE_URL` (Neon/Supabase/Turso if those ran earlier)
- Inject `better-auth`: generate `BETTER_AUTH_SECRET` at runtime, `BETTER_AUTH_URL`, `lib/auth.ts`, `app/api/auth/[...all]/route.ts`, client helper
- Document Drizzle/Prisma adapter choice; default to a Neon/Postgres-friendly config when `DATABASE_URL` looks like Postgres
- Validate: `GET /api/auth/ok` or equivalent session endpoint after files exist (dry-run skips)

## 7. Datadog (`datadog`, observability)

- Reuse [`src/engine/otel.ts`](src/engine/otel.ts) like Grafana/New Relic
- Provision/create API key via Datadog API when a PAT/app key with `api_keys_write` is supplied; otherwise accept an existing API key
- Inject OTLP endpoint + `dd-api-key` headers for the selected site (`datadoghq.com`, `us3`, `eu`, …)
- Validate: post a synthetic OTLP JSON signal to the site intake

## 8a. Cloudflare R2 (`r2`, storage)

- Reuse Cloudflare token helpers from [`src/engine/cloudflare-dns.ts`](src/engine/cloudflare-dns.ts); token needs R2 write, not only DNS
- Provision: `POST /accounts/{account_id}/r2/buckets`
- Inject `@aws-sdk/client-s3` pointed at `https://<account_id>.r2.cloudflarestorage.com`
- App credentials: Cloudflare API token can create buckets; S3 access key/secret still often come from the dashboard. Prompt for R2 S3 keys (or reuse provided ones) and write `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`
- Validate: `HeadBucket` / list objects

## 8b. AWS S3 (`s3`, storage)

- Reuse SES auth modes: setup `default | profile | accessKey`, app `accessKey | default` ([`src/adapters/ses.adapter.ts`](src/adapters/ses.adapter.ts))
- Provision: create bucket in the chosen region if missing
- Inject `@aws-sdk/client-s3`: `S3_BUCKET`, `AWS_REGION`, optional access keys
- Validate: `HeadBucket`

## 9. Vercel Analytics (`vercel`, analytics)

- Weak vendor API: no project create required
- Inject `@vercel/analytics` and `@vercel/speed-insights` into the root layout
- Optional `VERCEL_TOKEN` only if we later enable project analytics via Vercel API; v1 is install + inject
- Validate: packages present in `package.json` and layout contains the components (no live ingest proof without a deployed Vercel app)

## 10. Algolia (`algolia`, search)

- Cannot create applications via API. `existing` mode: application id + admin API key
- Provision: create a search-only key (`acl: ["search"]`) and an empty index name from config
- Inject `algoliasearch`: `NEXT_PUBLIC_ALGOLIA_APP_ID`, `NEXT_PUBLIC_ALGOLIA_SEARCH_KEY`, `ALGOLIA_ADMIN_KEY`
- Validate: list indices with the admin key

## Docs and README

After each adapter: service page, nav, services index. After all ten: remove the README limitation “Authentication providers are not currently included” and add the new services to the Services list.

## Verification per commit

`yarn lint --fix`, `yarn lint`, `yarn typecheck`, `yarn test:coverage`, `yarn docs:api`. Conventional commit `feat: added <vendor> adapter`. Rapid workflow: commit after verify, no push unless asked.
