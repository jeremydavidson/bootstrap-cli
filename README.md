# Bootstrap CLI

TypeScript CLI (`npx @org/bootstrap-cli`) that provisions, configures, tests, and validates
third-party developer service integrations for web applications.

## Services

- **Sentry** — create project, retrieve DSN, inject Next.js config
- **PostHog** — create project, retrieve API key, inject provider
- **Resend** — add domain, create API key, write client helper
- **Brevo** — onboard unlimited custom domains, apply DNS via Cloudflare, inject client config (Resend alternative)
- **Better Stack** — create uptime monitor, telemetry source, and error-tracking app (RUM JS tag)
- **Turso** — create database, retrieve connection URI + auth token

## Quick start

```bash
cd setup-monitoring
yarn install
yarn build
node dist/index.js --help
```

### Interactive

```bash
npx @org/bootstrap-cli --dir ../my-app
```

### Non-interactive

```bash
npx @org/bootstrap-cli --config ./bootstrap.config.json --non-interactive
```

## CLI flags

| Flag | Description |
| --- | --- |
| `-c, --config <path>` | Load `bootstrap.config.json` |
| `--non-interactive` | Skip prompts (requires `--config`) |
| `--dir <path>` | Target application directory |
| `--dry-run` | Skip provisioning and file mutations |
| `--skip-validation` | Skip synthetic validation checks |
| `--walkthrough` | Show live post-implementation dashboard |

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
    }
  },
  "tokens": {
    "sentry": "sntrys_…",
    "posthog": "phx_…"
  },
  "options": {
    "dryRun": false,
    "skipValidation": false,
    "walkthrough": true
  }
}
```

## Notes

- **Sentry** US organizations must call project APIs on `https://us.sentry.io` (the CLI reads `region_url` from org tokens and org `links.regionUrl`). A 403 from `https://sentry.io/api/0/projects/...` usually means the wrong API host, not missing PAT scopes.
- **Better Stack** needs a **Global API token** (Uptime + Telemetry + Errors). Telemetry defaults to the **Germany (EU)** region because free-tier orgs cannot create `us_west` sources. The CLI retries with the API's valid options if a region is rejected.
- **Brevo DNS** opens Cloudflare **Domain Connect** (`Authorize DNS records from Brevo`) for a one-time apply. The public Brevo API does not return Brevo's signed `sig`/`redirect_uri`; the CLI builds the same apply URL from `GET /v3/senders/domains/{domain}` plus branded-subdomain CNAMEs. If `CLOUDFLARE_API_TOKEN` is already set, records are upserted via the Cloudflare API instead. Copy/paste DNS is printed only when Cloudflare is skipped.
- **Brevo records** come from `GET /v3/senders/domains/{domain}`: `brevo_code`, `dmarc_record`, and either a legacy TXT `dkim_record` or CNAME `dkim1Record` / `dkim2Record`. The public API does not return branded-subdomain CNAMEs; those are generated from Brevo's documented pattern (`{prefix}-{domain}.brand.brevosend.com`, plus `r.` and `img.`). Set `brandedSubdomain` (for example `mail` or `hello`) or leave it unset to use the from-email local part.
- Better Stack's JS tag and `@sentry/nextjs` both instrument the browser. If session replay or error capture collides, keep one frontend SDK.

## Development

```bash
yarn lint
yarn typecheck
yarn test
yarn test:coverage
yarn build
```
