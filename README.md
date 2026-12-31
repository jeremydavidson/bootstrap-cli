# Bootstrap CLI

Provision, configure, and validate developer service integrations in existing
Next.js, Expo, and React Native applications from one repeatable command.

[![CI](https://github.com/jeremydavidson/bootstrap-cli/actions/workflows/ci.yml/badge.svg)](https://github.com/jeremydavidson/bootstrap-cli/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/%40jeremydavidson%2Fbootstrap-cli)](https://www.npmjs.com/package/@crossingcontour/bootstrap-cli)
[![Coverage](https://codecov.io/gh/jeremydavidson/bootstrap-cli/branch/main/graph/badge.svg)](https://codecov.io/gh/jeremydavidson/bootstrap-cli)

Bootstrap CLI turns a set of vendor credentials and a small configuration into
reviewable application changes: dependencies, environment variables, integration
clients, startup checks, and optional synthetic validation pages.

![Bootstrap CLI demo](demo/bootstrap-cli.svg)

The reproducible terminal demo script is in [`demo/bootstrap-cli.tape`](demo/bootstrap-cli.tape).

## Quick start

```bash
npx @crossingcontour/bootstrap-cli --dir /path/to/your-app
```

Install the CLI globally or link a local checkout:

```bash
npm install -g @crossingcontour/bootstrap-cli
bootstrap --help
bootstrap --version
```

```bash
yarn build
npm link
bootstrap --dir /path/to/your-app
```

The default command name is `bootstrap`. If that name is already a command or
alias on your system, the CLI asks for a different name and suggests
`crossing-bootstrap` or `tool-bootstrap`. `bootstrap-cli` remains available as a
fallback.

For CI or repeatable local runs:

```bash
npx @crossingcontour/bootstrap-cli \
  --config ./bootstrap.config.json \
  --non-interactive
```

Use `--dry-run` before making changes. Credentials are written only to the ignored
`.env.bootstrap` file when configuration persistence is requested.

## Why this exists

Service setup usually becomes a sequence of vendor dashboards, inconsistent snippets,
and integration code that is hard to verify. Bootstrap CLI provides one adapter contract
and one staged runner: discover the app, provision resources, install dependencies,
inject code, validate the integration, and report failures by service.

It supports Next.js 15 and 16, Expo, and bare React Native, including monorepos and
both `app` and `src/app` layouts.

## Run against any project

The published package is the recommended entry point. A local checkout is useful
when contributing.

## Local development

```bash
cd bootstrap-cli
yarn install
yarn build
npm link
bootstrap --help
```

### Interactive

```bash
bootstrap --dir ../my-app
```

### Non-interactive

```bash
bootstrap --config ./bootstrap.config.json --non-interactive
```

## Services

- **Sentry** — create project, retrieve DSN, inject Next.js config
- **PostHog** — create project, retrieve API key, inject provider
- **Resend** — add domain, create API key, write client helper
- **Brevo** — onboard unlimited custom domains, apply DNS via Cloudflare, inject client config (Resend alternative)
- **Amazon SES** — verify domain + Easy DKIM, optional Cloudflare DNS, inject `@aws-sdk/client-ses` with access-key or default-chain app auth
- **Twilio** — verify account, reuse or purchase an SMS-capable number, inject `twilio` client helper
- **Telnyx** — create/reuse a messaging profile, reuse or order an SMS number, inject `telnyx` client helper
- **Better Stack** — create uptime monitor, telemetry source, and error-tracking app (RUM JS tag)
- **Turso** — create database, retrieve connection URI + auth token
- **Grafana Cloud** — look up (or create) a stack, mint an OTLP write token, inject `@vercel/otel` over OTLP/HTTP for traces, logs, and metrics
- **New Relic** — create or reuse an ingest license key, inject the same OpenTelemetry SDK targeting New Relic’s OTLP traces/logs/metrics endpoints
- **Clerk** — create or reuse an authentication instance and inject Clerk Next.js configuration
- **Stripe** — reuse test-mode keys and validate account access
- **Neon** — inject a Neon Postgres connection and verify `SELECT 1`
- **Supabase** — create or reuse a project, inject SSR clients, and verify health
- **Upstash Redis** — provision or reuse a REST database and verify `PING`
- **Better Auth** — generate a self-hosted auth secret using an existing Postgres database
- **Datadog** — configure OTLP traces, logs, and metrics
- **Cloudflare R2** — provision or reuse an object-storage bucket
- **Amazon S3** — provision or reuse an object-storage bucket with AWS credential modes
- **Vercel Analytics** — inject Web Analytics and Speed Insights
- **Algolia** — connect an existing search app and index with a search-only browser key

## CLI flags

| Flag | Description |
| --- | --- |
| `-c, --config <path>` | Load `bootstrap.config.json` |
| `--non-interactive` | Skip prompts (requires `--config`) |
| `--dir <path>` | Target application directory |
| `--dry-run` | Skip provisioning and file mutations |
| `--skip-validation` | Skip synthetic validation checks |
| `--walkthrough` | Show live post-implementation dashboard |
| `--inject-test-harness` | Inject self-contained `/platform-lab` proof pages (fetch only, no extra npm deps) |
| `--next-app <path>` | Next.js app relative to `--dir`. Repeat once per app in a monorepo |
| `--expo-app <path>` | Expo or React Native app relative to `--dir`. Repeat once per app |
| `--pulumi-project <path>` | Pulumi project relative to `--dir`. Repeatable |
| `--pulumi-stack <name>` | Stack to configure (default `dev`). Repeatable |
| `--pulumi-overwrite` | Replace stack config values that are already set |
| `--upgrade-next` | Run `@next/codemod upgrade latest` when Next.js is older than 15 |
| `--allow-unsupported-next` | Continue when Next.js is outside 15.x-16.x |

## Next.js apps

The CLI looks for every Next.js app under the target directory, including monorepos
(`packages/web`, `packages/portal`, `apps/web`). An app is a directory with
`next.config.js`, `next.config.mjs`, `next.config.ts`, or `next.config.mts`
(first match wins; `.cjs` and `.cts` are detected and rejected), or a `next`
dependency plus an `app` or `pages` router.

Next.js does not let you rename the app directory. Relative to each config file it
uses `app/` or, when that is absent, `src/app/`. The same rule applies to `pages/`
and `src/pages/`. `pageExtensions` in `next.config.*` changes layout filenames
(`layout.page.tsx`) and the instrumentation filename. `distDir` is build output
only. A `src/` directory makes Next load `src/instrumentation.*` and ignore a root
copy.

Interactive runs list every app and ask which ones to configure. One app is
confirmed, then used. Several apps in non-interactive mode need `options.nextApps`
or repeated `--next-app`. Dependencies install in each selected app. The package
manager is detected from the nearest lockfile, so a workspace root lockfile still
wins.

Next.js 15 and 16 are supported. The app directory rules are the same. Next.js 16
renames `middleware.ts` to `proxy.ts`, enables Turbopack by default, and moves
`experimental.turbopack` to top-level `turbopack`. Versions older than 15 can be
upgraded with the official codemod before injection. Versions newer than 16 are
reported; the codemod cannot move them back into range.

```bash
bootstrap --dir /path/to/monorepo --next-app packages/web --next-app packages/portal
bootstrap --config ./bootstrap.config.json --non-interactive --upgrade-next
```

```json
"options": {
  "nextApps": ["packages/web", "packages/portal"],
  "upgradeNext": false,
  "allowUnsupportedNext": false
}
```

## Expo and React Native apps

The CLI scans the target directory for Next.js, Expo, and React Native apps and asks
which to configure. When it finds none, it asks which folder to bootstrap anyway. In
non-interactive mode, a single app is used; several need `--next-app` and
`--expo-app`, or `options.nextApps` and `options.expoApps`.

```bash
bootstrap --dir /path/to/monorepo --next-app apps/web --expo-app apps/mobile
```

Every service is supported. What lands in the app depends on where the SDK can run:

In-app wiring needs Expo's tooling to load `EXPO_PUBLIC_` values. A bare React Native app
without the `expo` package gets env files and server helpers only. Run
`npx install-expo-modules@latest` first to get the rest.

- **Env files.** Values go to each existing `.env` and `.env.local` (or a new
  `.env.local`) in the app, or in the workspace root when that is where the
  `EXPO_PUBLIC_` variables live. New keys are listed in `.env.example` with empty
  values. Files tracked by git, or that git cannot check, are not written to.
- **Secrets.** Browser-safe values use the `EXPO_PUBLIC_` prefix. Everything else has
  no prefix, so Metro never inlines it.
- **In-app SDKs.** Sentry, PostHog, Clerk, Stripe, Supabase, Algolia, Better Auth,
  Better Stack, and Vercel Analytics (Expo web) get modules in `lib/bootstrap/`, and
  the root layout or `App` is wrapped with `withBootstrap`. An app that already
  depends on an SDK keeps its own setup. The Better Stack source token
  ships in the bundle, as it does in the Next.js browser integration. It can only send logs.
- **Server helpers.** Email, SMS, database, storage, cache, and OpenTelemetry helpers,
  plus server startup checks, go to `server/bootstrap/` (or `server/src/bootstrap/`).
  Import them only from server code and call `runStartupChecks()` at boot.
- **Native config.** Packages are installed with `expo install`, config plugins are
  added to `app.json`, and Sentry's Metro config is applied when there is no Metro config or
  `metro.config.js` is unmodified. With no `app.json`, or an `app.config.ts` that does not
  build on it, the CLI prints the plugins to add.
- **Checks and test harness.** The app logs masked public variables at startup.
  The harness is a `platform-lab` screen.

Sentry Expo projects use `"platform": "react-native"`.

## Pulumi infrastructure

Pulumi projects are detected next to the apps and listed in the same prompt. For each
selected project and stack, the CLI writes provisioned values into stack config with
`pulumi config set`, using keys such as `<project>:clerkSecretKey`.

```bash
bootstrap --dir /path/to/repo --expo-app . --pulumi-project infra --pulumi-stack dev
```

- **Secrets** are encrypted by the stack's own secrets provider and passed to the CLI
  on stdin. A value is stored in plain text only when it is browser-safe or clearly
  not sensitive (region, domain, endpoint). Master tokens and AWS credentials are not
  written. A URL with credentials, a query, or a long path segment is encrypted.
- **Infrastructure only.** Naming `--pulumi-project` without `--next-app` or
  `--expo-app` leaves application code and env files alone.
- **Stacks** default to `dev`, must exist in every selected project, and are checked
  before anything is provisioned. Provisioned values are usually development keys, so
  choose production stacks deliberately.
- **Existing keys** are kept unless you pass `--pulumi-overwrite`.
- **Program access.** For Node.js projects the CLI writes `bootstrap-config.ts` with
  `bootstrapEnvironment()` and `bootstrapPublicEnvironment()`. It does not edit your
  resources, so spread those into the function, container, or web build environment.

Apps selected in the same run still get their `.env` and `.env.local` updates. A run that
selects only Pulumi projects writes no env files.

The Pulumi CLI must be installed and able to reach the stack's backend, with whatever
`AWS_PROFILE`, `PULUMI_BACKEND_URL`, or passphrase it normally needs. Run
`pulumi preview` afterwards. The CLI never runs `pulumi up`.

In config files, use `options.pulumiProjects`, `options.pulumiStacks`, and
`options.pulumiOverwrite`.

## Example config

```json
{
  "targetDir": "../my-app",
  "services": {
    "sentry": {
      "enabled": true,
      "orgSlug": "acme",
      "projectName": "web",
      "platform": "javascript-nextjs"
    },
    "posthog": {
      "enabled": true,
      "projectName": "web",
      "host": "https://us.i.posthog.com"
    },
    "grafana": {
      "enabled": true,
      "mode": "existing",
      "orgSlug": "acme",
      "stackSlug": "web",
      "serviceName": "web",
      "serviceNamespace": "web",
      "deploymentEnvironment": "development",
      "exportLogs": true,
      "exportMetrics": true,
      "captureConsoleLogs": true
    },
    "newrelic": {
      "enabled": true,
      "mode": "existing",
      "accountId": 1234567,
      "region": "us",
      "serviceName": "web",
      "serviceNamespace": "default",
      "deploymentEnvironment": "development",
      "exportLogs": true,
      "exportMetrics": true,
      "captureConsoleLogs": true
    }
  },
  "tokens": {
    "sentry": "sntrys_…",
    "posthog": "phx_…",
    "grafana": "glc_…",
    "newrelic": "NRAL_…"
  },
  "options": {
    "dryRun": false,
    "skipValidation": false,
    "walkthrough": true,
    "injectTestHarness": true
  }
}
```

## Notes

- **Sentry** US organizations must call project APIs on `https://us.sentry.io` (the CLI reads `region_url` from org tokens and org `links.regionUrl`). A 403 from `https://sentry.io/api/0/projects/...` usually means the wrong API host, not missing PAT scopes.
- **Better Stack** needs a **Global API token** (Uptime + Telemetry + Errors). Telemetry defaults to the **Germany (EU)** region because free-tier orgs cannot create `us_west` sources. The CLI retries with the API's valid options if a region is rejected.
- Saving `bootstrap.config.json` interactively asks whether to **replace** services with this run's selection or **merge** this run into the existing file (other services and unchanged props are kept).
- **Startup checks** are injected into Next.js `instrumentation.ts` and run when the app server starts. They log each requested platform with colorful icons, obfuscate secrets, probe connectivity, and fail startup if a platform is missing or unreachable. Set `SKIP_STARTUP_CHECKS=1` to bypass.
- **Grafana Cloud** uses OpenTelemetry (`@vercel/otel` + OTLP/HTTP `http/protobuf`) for **traces, logs, and metrics**. The Cloud API token needs `stacks:read` and `accesspolicies:write`. OTLP Basic auth uses the hosted metrics instance id (`hmInstancePromId`) as the username. Interactive setup prompts for `service.name`, `service.namespace`, deployment environment, and whether to export logs/metrics and forward `console.*`. Traces show in Explore / Tempo; Application Observability fills after real **server** spans (load a Next.js page). Browser RUM needs Grafana Faro and is not injected here.
- **New Relic** also uses that shared OTel module. Existing mode treats the master token as an ingest license key. Create mode calls NerdGraph with a User API key to mint one. The OTLP header is `api-key=<license key>`. Look under **APM & Services → Services - OpenTelemetry**, plus Logs and Metrics. Classic **Applications** is the APM agent entity and will stay empty. Do not inject the New Relic Node Hybrid Agent or Browser agent alongside this on Vercel.
- **Test harness** (interactive prompt, or `options.injectTestHarness` / `--inject-test-harness`) writes `/platform-lab` pages for **every** supported platform (Sentry, PostHog, Resend, Brevo, Amazon SES, Twilio, Telnyx, Better Stack, Turso, Grafana Cloud, New Relic, Clerk), even ones you did not enable. Pages and `app/api/platform-lab` use `fetch` plus built-in React/Next.js only — no vendor SDKs. Missing env vars render as “not configured” instead of crashing.
- **Amazon SES auth**: setup supports `default` (credential chain), `profile` (`~/.aws/*`), or static `accessKey`. App runtime supports writing access keys into `.env` or relying on the default chain (IAM role). Non-interactive sentinels: `tokens.ses` = `aws-default` or `aws-profile`, or the secret access key when using `accessKey`.
- **Twilio** master token is the Auth Token; config needs `accountSid`. Existing mode reuses a number already on the account; create mode searches AvailablePhoneNumbers and purchases one. Optional `testPhone` sends a validation SMS. Env: `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER` (plus optional API key sid/secret).
- **Telnyx** master token is an API v2 key (`KEY…`). The CLI creates or reuses a messaging profile, then reuses or orders a number. Optional `testPhone` sends a validation SMS. Env: `TELNYX_API_KEY`, `TELNYX_PHONE_NUMBER`, `TELNYX_MESSAGING_PROFILE_ID`.
- **Clerk** uses a Platform API token to create or reuse an application and development instance. Without one, create mode provisions an accountless development application and returns a claim URL. Existing mode also accepts an instance secret key. Env: `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`.
- **Brevo DNS** can be applied via a Cloudflare **API token** (`Zone:Read` + `DNS:Edit`). Set `CLOUDFLARE_API_TOKEN` / `cloudflareApiToken`, or let the CLI open the token-create page and paste once. Records come from `GET /v3/senders/domains/{domain}` plus generated branded-subdomain CNAMEs. Copy/paste DNS is printed only when Cloudflare is skipped.
- **Brevo authorised IPs**: if Brevo returns HTTP 401 about an unrecognized IP, that is an allowlist block (not a bad API key). The CLI opens [Authorised IPs](https://app.brevo.com/security/authorised_ips), asks you to add the IP, and retries after you confirm.
- **Brevo existing domains**: the CLI asks for the Brevo API key before domain prompts. If the entered domain is already authenticated, it confirms reuse, skips DNS/Cloudflare/branding questions, and only wires the project (`mode: "existing"`).
- **Brevo records** come from `GET /v3/senders/domains/{domain}`: `brevo_code`, `dmarc_record`, and either a legacy TXT `dkim_record` or CNAME `dkim1Record` / `dkim2Record`. The public API does not return branded-subdomain CNAMEs; those are generated from Brevo's documented pattern (`{prefix}-{domain}.brand.brevosend.com`, plus `r.` and `img.`). Set `brandedSubdomain` (for example `mail` or `hello`) or leave it unset to use the from-email local part.
- **Better Stack / Next config**: `withBetterStack` wrapping supports ESM `export default` and CommonJS `module.exports` (`next.config.js`, `.mjs`, `.ts`, and `.mts`). The CLI wraps the file Next.js actually loads.
- Better Stack's JS tag and `@sentry/nextjs` both instrument the browser. If session replay or error capture collides, keep one frontend SDK.

## Documentation

- Guides and architecture: [Mintlify docs](https://bootstrap-cli.mintlify.app/)
- TypeScript API reference (TypeDoc): [jeremydavidson.github.io/bootstrap-cli](https://jeremydavidson.github.io/bootstrap-cli/)

The API site is generated from TSDoc in `src/` and published to the `docs` branch
by GitHub Actions on pushes to `main`. Locally:

```bash
yarn docs:api
```

## Development

```bash
yarn lint
yarn typecheck
yarn test
yarn test:coverage
yarn build
yarn docs:api
```

## Limitations

- Next.js 15 and 16 are the supported Next.js versions.
- React Native cannot run most server SDKs. Those helpers need an Expo API route or a
  backend to call them.
- The CLI mutates an existing application; it is not a general-purpose app generator.
- Generic OTLP/HTTP supports compatible collectors and vendors through custom headers.
- Vendor APIs, account permissions, regional availability, and DNS propagation can
  affect provisioning.
- Authentication providers are not currently included.

See the [Mintlify documentation](https://bootstrap-cli.mintlify.app/) for the
architecture, security model, and provider-specific details, and the
[TypeDoc API reference](https://jeremydavidson.github.io/bootstrap-cli/) for
module-level symbols.
