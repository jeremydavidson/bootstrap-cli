[**@crossingcontour/bootstrap-cli**](../../../README.md)

***

[@crossingcontour/bootstrap-cli](../../../README.md) / [config/schema](../README.md) / SentryServiceConfigSchema

# Variable: SentryServiceConfigSchema

> `const` **SentryServiceConfigSchema**: `ZodObject`\<\{ `enabled`: `ZodDefault`\<`ZodBoolean`\>; `mode`: `ZodDefault`\<`ZodEnum`\<\[`"create"`, `"existing"`\]\>\>; `orgSlug`: `ZodString`; `teamSlug`: `ZodOptional`\<`ZodString`\>; `projectName`: `ZodString`; `projectSlug`: `ZodOptional`\<`ZodString`\>; `platform`: `ZodDefault`\<`ZodEnum`\<\[`"javascript-nextjs"`, `"javascript"`, `"node"`\]\>\>; \}, `"strip"`, `ZodTypeAny`, \{ `enabled`: `boolean`; `mode`: `"create"` \| `"existing"`; `orgSlug`: `string`; `teamSlug?`: `string`; `projectName`: `string`; `projectSlug?`: `string`; `platform`: `"javascript-nextjs"` \| `"javascript"` \| `"node"`; \}, \{ `enabled?`: `boolean`; `mode?`: `"create"` \| `"existing"`; `orgSlug`: `string`; `teamSlug?`: `string`; `projectName`: `string`; `projectSlug?`: `string`; `platform?`: `"javascript-nextjs"` \| `"javascript"` \| `"node"`; \}\>

Defined in: [config/schema.ts:35](https://github.com/jeremydavidson/bootstrap-cli/blob/ef8205a1d16e51232cedb8f0243e95aa80055908/src/config/schema.ts#L35)
