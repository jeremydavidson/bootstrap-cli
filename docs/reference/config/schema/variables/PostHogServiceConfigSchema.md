[**@crossingcontour/bootstrap-cli**](../../../README.md)

***

[@crossingcontour/bootstrap-cli](../../../README.md) / [config/schema](../README.md) / PostHogServiceConfigSchema

# Variable: PostHogServiceConfigSchema

> `const` **PostHogServiceConfigSchema**: `ZodObject`\<\{ `enabled`: `ZodDefault`\<`ZodBoolean`\>; `mode`: `ZodDefault`\<`ZodEnum`\<\[`"create"`, `"existing"`\]\>\>; `projectName`: `ZodString`; `existingProjectId`: `ZodOptional`\<`ZodUnion`\<\[`ZodString`, `ZodNumber`\]\>\>; `host`: `ZodDefault`\<`ZodString`\>; \}, `"strip"`, `ZodTypeAny`, \{ `enabled`: `boolean`; `mode`: `"create"` \| `"existing"`; `projectName`: `string`; `existingProjectId?`: `string` \| `number`; `host`: `string`; \}, \{ `enabled?`: `boolean`; `mode?`: `"create"` \| `"existing"`; `projectName`: `string`; `existingProjectId?`: `string` \| `number`; `host?`: `string`; \}\>

Defined in: [config/schema.ts:46](https://github.com/jeremydavidson/bootstrap-cli/blob/ef8205a1d16e51232cedb8f0243e95aa80055908/src/config/schema.ts#L46)
