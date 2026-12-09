[**@crossingcontour/bootstrap-cli**](../../../README.md)

***

[@crossingcontour/bootstrap-cli](../../../README.md) / [config/schema](../README.md) / parseBootstrapConfig

# Function: parseBootstrapConfig()

> **parseBootstrapConfig**(`input`): `object`

Defined in: [config/schema.ts:228](https://github.com/jeremydavidson/bootstrap-cli/blob/ef8205a1d16e51232cedb8f0243e95aa80055908/src/config/schema.ts#L228)

## Parameters

### input

`unknown`

## Returns

`object`

### targetDir

> **targetDir**: `string`

### services

> **services**: `object` = `ServicesConfigSchema`

#### services.sentry?

> `optional` **sentry?**: `object`

#### services.sentry.enabled

> **enabled**: `boolean`

#### services.sentry.mode

> **mode**: `"create"` \| `"existing"`

#### services.sentry.orgSlug

> **orgSlug**: `string`

#### services.sentry.teamSlug?

> `optional` **teamSlug?**: `string`

#### services.sentry.projectName

> **projectName**: `string`

#### services.sentry.projectSlug?

> `optional` **projectSlug?**: `string`

#### services.sentry.platform

> **platform**: `"javascript-nextjs"` \| `"javascript"` \| `"node"`

#### services.posthog?

> `optional` **posthog?**: `object`

#### services.posthog.enabled

> **enabled**: `boolean`

#### services.posthog.mode

> **mode**: `"create"` \| `"existing"`

#### services.posthog.projectName

> **projectName**: `string`

#### services.posthog.existingProjectId?

> `optional` **existingProjectId?**: `string` \| `number`

#### services.posthog.host

> **host**: `string`

#### services.resend?

> `optional` **resend?**: `object`

#### services.resend.enabled

> **enabled**: `boolean`

#### services.resend.domain

> **domain**: `string`

#### services.resend.apiKeyName

> **apiKeyName**: `string`

#### services.resend.testEmail?

> `optional` **testEmail?**: `string`

#### services.brevo?

> `optional` **brevo?**: `object`

#### services.brevo.enabled

> **enabled**: `boolean`

#### services.brevo.mode

> **mode**: `"create"` \| `"existing"`

#### services.brevo.domain

> **domain**: `string`

#### services.brevo.fromEmail?

> `optional` **fromEmail?**: `string`

#### services.brevo.fromName

> **fromName**: `string`

#### services.brevo.testEmail?

> `optional` **testEmail?**: `string`

#### services.brevo.attemptAuthenticate?

> `optional` **attemptAuthenticate?**: `boolean`

#### services.brevo.applyDnsViaCloudflare

> **applyDnsViaCloudflare**: `boolean`

#### services.brevo.cloudflareApiToken?

> `optional` **cloudflareApiToken?**: `string`

#### services.brevo.brandedSubdomain?

> `optional` **brandedSubdomain?**: `string`

#### services.twilio?

> `optional` **twilio?**: `object`

#### services.twilio.enabled

> **enabled**: `boolean`

#### services.twilio.mode

> **mode**: `"create"` \| `"existing"`

#### services.twilio.accountSid

> **accountSid**: `string`

#### services.twilio.phoneNumber?

> `optional` **phoneNumber?**: `string`

#### services.twilio.areaCode?

> `optional` **areaCode?**: `string`

#### services.twilio.countryCode

> **countryCode**: `string`

#### services.twilio.friendlyName

> **friendlyName**: `string`

#### services.twilio.testPhone?

> `optional` **testPhone?**: `string`

#### services.telnyx?

> `optional` **telnyx?**: `object`

#### services.telnyx.enabled

> **enabled**: `boolean`

#### services.telnyx.mode

> **mode**: `"create"` \| `"existing"`

#### services.telnyx.phoneNumber?

> `optional` **phoneNumber?**: `string`

#### services.telnyx.areaCode?

> `optional` **areaCode?**: `string`

#### services.telnyx.countryCode

> **countryCode**: `string`

#### services.telnyx.messagingProfileName

> **messagingProfileName**: `string`

#### services.telnyx.messagingProfileId?

> `optional` **messagingProfileId?**: `string`

#### services.telnyx.testPhone?

> `optional` **testPhone?**: `string`

#### services.betterstack?

> `optional` **betterstack?**: `object`

#### services.betterstack.enabled

> **enabled**: `boolean`

#### services.betterstack.monitorUrl

> **monitorUrl**: `string`

#### services.betterstack.monitorName

> **monitorName**: `string`

#### services.betterstack.checkFrequency

> **checkFrequency**: `number`

#### services.betterstack.appName?

> `optional` **appName?**: `string`

#### services.betterstack.teamName?

> `optional` **teamName?**: `string`

#### services.betterstack.dataRegion

> **dataRegion**: `"us_west"` \| `"germany"` \| `"singapore"`

#### services.turso?

> `optional` **turso?**: `object`

#### services.turso.enabled

> **enabled**: `boolean`

#### services.turso.orgSlug

> **orgSlug**: `string`

#### services.turso.databaseName

> **databaseName**: `string`

#### services.turso.group

> **group**: `string`

#### services.turso.location

> **location**: `string`

#### services.grafana?

> `optional` **grafana?**: `object`

#### services.grafana.serviceName

> **serviceName**: `string`

#### services.grafana.serviceNamespace?

> `optional` **serviceNamespace?**: `string`

#### services.grafana.deploymentEnvironment

> **deploymentEnvironment**: `"development"` \| `"preview"` \| `"production"`

#### services.grafana.exportLogs

> **exportLogs**: `boolean`

#### services.grafana.exportMetrics

> **exportMetrics**: `boolean`

#### services.grafana.captureConsoleLogs

> **captureConsoleLogs**: `boolean`

#### services.grafana.enabled

> **enabled**: `boolean`

#### services.grafana.mode

> **mode**: `"create"` \| `"existing"`

#### services.grafana.orgSlug

> **orgSlug**: `string`

#### services.grafana.stackSlug

> **stackSlug**: `string`

#### services.grafana.region

> **region**: `string`

#### services.newrelic?

> `optional` **newrelic?**: `object`

#### services.newrelic.serviceName

> **serviceName**: `string`

#### services.newrelic.serviceNamespace?

> `optional` **serviceNamespace?**: `string`

#### services.newrelic.deploymentEnvironment

> **deploymentEnvironment**: `"development"` \| `"preview"` \| `"production"`

#### services.newrelic.exportLogs

> **exportLogs**: `boolean`

#### services.newrelic.exportMetrics

> **exportMetrics**: `boolean`

#### services.newrelic.captureConsoleLogs

> **captureConsoleLogs**: `boolean`

#### services.newrelic.enabled

> **enabled**: `boolean`

#### services.newrelic.mode

> **mode**: `"create"` \| `"existing"`

#### services.newrelic.accountId

> **accountId**: `number`

#### services.newrelic.region

> **region**: `"us"` \| `"eu"` \| `"jp"`

#### services.otlp?

> `optional` **otlp?**: `object`

#### services.otlp.serviceName

> **serviceName**: `string`

#### services.otlp.serviceNamespace?

> `optional` **serviceNamespace?**: `string`

#### services.otlp.deploymentEnvironment

> **deploymentEnvironment**: `"development"` \| `"preview"` \| `"production"`

#### services.otlp.exportLogs

> **exportLogs**: `boolean`

#### services.otlp.exportMetrics

> **exportMetrics**: `boolean`

#### services.otlp.captureConsoleLogs

> **captureConsoleLogs**: `boolean`

#### services.otlp.enabled

> **enabled**: `boolean`

#### services.otlp.endpoint

> **endpoint**: `string`

#### services.otlp.headers

> **headers**: `Record`\<`string`, `string`\>

### tokens?

> `optional` **tokens?**: `object`

#### tokens.sentry?

> `optional` **sentry?**: `string`

#### tokens.posthog?

> `optional` **posthog?**: `string`

#### tokens.resend?

> `optional` **resend?**: `string`

#### tokens.brevo?

> `optional` **brevo?**: `string`

#### tokens.twilio?

> `optional` **twilio?**: `string`

#### tokens.telnyx?

> `optional` **telnyx?**: `string`

#### tokens.betterstack?

> `optional` **betterstack?**: `string`

#### tokens.turso?

> `optional` **turso?**: `string`

#### tokens.grafana?

> `optional` **grafana?**: `string`

#### tokens.newrelic?

> `optional` **newrelic?**: `string`

#### tokens.otlp?

> `optional` **otlp?**: `string`

### options

> **options**: `object`

#### options.dryRun

> **dryRun**: `boolean`

#### options.skipValidation

> **skipValidation**: `boolean`

#### options.walkthrough

> **walkthrough**: `boolean`

#### options.injectTestHarness

> **injectTestHarness**: `boolean`

#### options.packageManager?

> `optional` **packageManager?**: `"pnpm"` \| `"npm"` \| `"yarn"` \| `"bun"`

#### options.nextApps?

> `optional` **nextApps?**: `string`[]

#### options.upgradeNext

> **upgradeNext**: `boolean`

#### options.allowUnsupportedNext

> **allowUnsupportedNext**: `boolean`
