# Bootstrap CLI

TypeScript CLI (`npx @org/bootstrap-cli`) that provisions, configures, tests, and validates
third-party developer service integrations for web applications.

## Services

- **Sentry** — create project, retrieve DSN, inject Next.js config
- **PostHog** — create project, retrieve API key, inject provider
- **Resend** — add domain, create API key, write client helper
- **Brevo** — onboard unlimited custom domains, write DNS + client config (Resend alternative)
- **Better Stack Uptime** — create HTTP monitor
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

## Development

```bash
yarn lint
yarn typecheck
yarn test
yarn test:coverage
yarn build
```
