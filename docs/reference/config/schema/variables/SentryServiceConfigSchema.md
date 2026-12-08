[**@jeremydavidson/bootstrap-cli**](../../../README.md)

***

[@jeremydavidson/bootstrap-cli](../../../README.md) / [config/schema](../README.md) / SentryServiceConfigSchema

# Variable: SentryServiceConfigSchema

> `const` **SentryServiceConfigSchema**: `ZodObject`\<\{ `enabled`: `ZodDefault`\<`ZodBoolean`\>; `mode`: `ZodDefault`\<`ZodEnum`\<\[`"create"`, `"existing"`\]\>\>; `orgSlug`: `ZodString`; `teamSlug`: `ZodOptional`\<`ZodString`\>; `projectName`: `ZodString`; `projectSlug`: `ZodOptional`\<`ZodString`\>; `platform`: `ZodDefault`\<`ZodEnum`\<\[`"javascript-nextjs"`, `"javascript"`, `"node"`\]\>\>; \}, `"strip"`, `ZodTypeAny`, \{ `enabled`: `boolean`; `mode`: `"create"` \| `"existing"`; `orgSlug`: `string`; `teamSlug?`: `string`; `projectName`: `string`; `projectSlug?`: `string`; `platform`: `"javascript-nextjs"` \| `"javascript"` \| `"node"`; \}, \{ `enabled?`: `boolean`; `mode?`: `"create"` \| `"existing"`; `orgSlug`: `string`; `teamSlug?`: `string`; `projectName`: `string`; `projectSlug?`: `string`; `platform?`: `"javascript-nextjs"` \| `"javascript"` \| `"node"`; \}\>

Defined in: config/schema.ts:34
