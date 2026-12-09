[**@crossingcontour/bootstrap-cli**](../../../README.md)

***

[@crossingcontour/bootstrap-cli](../../../README.md) / [config/schema](../README.md) / BetterStackServiceConfigSchema

# Variable: BetterStackServiceConfigSchema

> `const` **BetterStackServiceConfigSchema**: `ZodObject`\<\{ `enabled`: `ZodDefault`\<`ZodBoolean`\>; `monitorUrl`: `ZodString`; `monitorName`: `ZodString`; `checkFrequency`: `ZodDefault`\<`ZodNumber`\>; `appName`: `ZodOptional`\<`ZodString`\>; `teamName`: `ZodOptional`\<`ZodString`\>; `dataRegion`: `ZodDefault`\<`ZodEnum`\<\[`"us_west"`, `"germany"`, `"singapore"`\]\>\>; \}, `"strip"`, `ZodTypeAny`, \{ `enabled`: `boolean`; `monitorUrl`: `string`; `monitorName`: `string`; `checkFrequency`: `number`; `appName?`: `string`; `teamName?`: `string`; `dataRegion`: `"us_west"` \| `"germany"` \| `"singapore"`; \}, \{ `enabled?`: `boolean`; `monitorUrl`: `string`; `monitorName`: `string`; `checkFrequency?`: `number`; `appName?`: `string`; `teamName?`: `string`; `dataRegion?`: `"us_west"` \| `"germany"` \| `"singapore"`; \}\>

Defined in: [config/schema.ts:101](https://github.com/jeremydavidson/bootstrap-cli/blob/ef8205a1d16e51232cedb8f0243e95aa80055908/src/config/schema.ts#L101)
