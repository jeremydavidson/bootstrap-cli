[**@crossingcontour/bootstrap-cli**](../../../README.md)

***

[@crossingcontour/bootstrap-cli](../../../README.md) / [config/schema](../README.md) / OtelSignalsConfigSchema

# Variable: OtelSignalsConfigSchema

> `const` **OtelSignalsConfigSchema**: `ZodObject`\<\{ `serviceName`: `ZodDefault`\<`ZodString`\>; `serviceNamespace`: `ZodOptional`\<`ZodString`\>; `deploymentEnvironment`: `ZodDefault`\<`ZodEnum`\<\[`"development"`, `"preview"`, `"production"`\]\>\>; `exportLogs`: `ZodDefault`\<`ZodBoolean`\>; `exportMetrics`: `ZodDefault`\<`ZodBoolean`\>; `captureConsoleLogs`: `ZodDefault`\<`ZodBoolean`\>; \}, `"strip"`, `ZodTypeAny`, \{ `serviceName`: `string`; `serviceNamespace?`: `string`; `deploymentEnvironment`: `"development"` \| `"preview"` \| `"production"`; `exportLogs`: `boolean`; `exportMetrics`: `boolean`; `captureConsoleLogs`: `boolean`; \}, \{ `serviceName?`: `string`; `serviceNamespace?`: `string`; `deploymentEnvironment?`: `"development"` \| `"preview"` \| `"production"`; `exportLogs?`: `boolean`; `exportMetrics?`: `boolean`; `captureConsoleLogs?`: `boolean`; \}\>

Defined in: [config/schema.ts:129](https://github.com/jeremydavidson/bootstrap-cli/blob/ef8205a1d16e51232cedb8f0243e95aa80055908/src/config/schema.ts#L129)
