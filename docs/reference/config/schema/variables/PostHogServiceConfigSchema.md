[**@jeremydavidson/bootstrap-cli**](../../../README.md)

***

[@jeremydavidson/bootstrap-cli](../../../README.md) / [config/schema](../README.md) / PostHogServiceConfigSchema

# Variable: PostHogServiceConfigSchema

> `const` **PostHogServiceConfigSchema**: `ZodObject`\<\{ `enabled`: `ZodDefault`\<`ZodBoolean`\>; `mode`: `ZodDefault`\<`ZodEnum`\<\[`"create"`, `"existing"`\]\>\>; `projectName`: `ZodString`; `existingProjectId`: `ZodOptional`\<`ZodUnion`\<\[`ZodString`, `ZodNumber`\]\>\>; `host`: `ZodDefault`\<`ZodString`\>; \}, `"strip"`, `ZodTypeAny`, \{ `enabled`: `boolean`; `mode`: `"create"` \| `"existing"`; `projectName`: `string`; `existingProjectId?`: `string` \| `number`; `host`: `string`; \}, \{ `enabled?`: `boolean`; `mode?`: `"create"` \| `"existing"`; `projectName`: `string`; `existingProjectId?`: `string` \| `number`; `host?`: `string`; \}\>

Defined in: config/schema.ts:44
