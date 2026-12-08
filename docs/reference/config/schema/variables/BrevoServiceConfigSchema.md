[**@jeremydavidson/bootstrap-cli**](../../../README.md)

***

[@jeremydavidson/bootstrap-cli](../../../README.md) / [config/schema](../README.md) / BrevoServiceConfigSchema

# Variable: BrevoServiceConfigSchema

> `const` **BrevoServiceConfigSchema**: `ZodObject`\<\{ `enabled`: `ZodDefault`\<`ZodBoolean`\>; `mode`: `ZodDefault`\<`ZodEnum`\<\[`"create"`, `"existing"`\]\>\>; `domain`: `ZodString`; `fromEmail`: `ZodOptional`\<`ZodString`\>; `fromName`: `ZodDefault`\<`ZodString`\>; `testEmail`: `ZodOptional`\<`ZodString`\>; `attemptAuthenticate`: `ZodOptional`\<`ZodBoolean`\>; `applyDnsViaCloudflare`: `ZodDefault`\<`ZodBoolean`\>; `cloudflareApiToken`: `ZodOptional`\<`ZodString`\>; `brandedSubdomain`: `ZodOptional`\<`ZodString`\>; \}, `"strip"`, `ZodTypeAny`, \{ `enabled`: `boolean`; `mode`: `"create"` \| `"existing"`; `domain`: `string`; `fromEmail?`: `string`; `fromName`: `string`; `testEmail?`: `string`; `attemptAuthenticate?`: `boolean`; `applyDnsViaCloudflare`: `boolean`; `cloudflareApiToken?`: `string`; `brandedSubdomain?`: `string`; \}, \{ `enabled?`: `boolean`; `mode?`: `"create"` \| `"existing"`; `domain`: `string`; `fromEmail?`: `string`; `fromName?`: `string`; `testEmail?`: `string`; `attemptAuthenticate?`: `boolean`; `applyDnsViaCloudflare?`: `boolean`; `cloudflareApiToken?`: `string`; `brandedSubdomain?`: `string`; \}\>

Defined in: config/schema.ts:59
