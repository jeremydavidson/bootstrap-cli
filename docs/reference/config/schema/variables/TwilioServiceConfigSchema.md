[**@jeremydavidson/bootstrap-cli**](../../../README.md)

***

[@jeremydavidson/bootstrap-cli](../../../README.md) / [config/schema](../README.md) / TwilioServiceConfigSchema

# Variable: TwilioServiceConfigSchema

> `const` **TwilioServiceConfigSchema**: `ZodObject`\<\{ `enabled`: `ZodDefault`\<`ZodBoolean`\>; `mode`: `ZodDefault`\<`ZodEnum`\<\[`"create"`, `"existing"`\]\>\>; `accountSid`: `ZodString`; `phoneNumber`: `ZodOptional`\<`ZodString`\>; `areaCode`: `ZodOptional`\<`ZodString`\>; `countryCode`: `ZodDefault`\<`ZodString`\>; `friendlyName`: `ZodDefault`\<`ZodString`\>; `testPhone`: `ZodOptional`\<`ZodString`\>; \}, `"strip"`, `ZodTypeAny`, \{ `enabled`: `boolean`; `mode`: `"create"` \| `"existing"`; `accountSid`: `string`; `phoneNumber?`: `string`; `areaCode?`: `string`; `countryCode`: `string`; `friendlyName`: `string`; `testPhone?`: `string`; \}, \{ `enabled?`: `boolean`; `mode?`: `"create"` \| `"existing"`; `accountSid`: `string`; `phoneNumber?`: `string`; `areaCode?`: `string`; `countryCode?`: `string`; `friendlyName?`: `string`; `testPhone?`: `string`; \}\>

Defined in: config/schema.ts:72
