[**@jeremydavidson/bootstrap-cli**](../../../README.md)

***

[@jeremydavidson/bootstrap-cli](../../../README.md) / [config/schema](../README.md) / TelnyxServiceConfigSchema

# Variable: TelnyxServiceConfigSchema

> `const` **TelnyxServiceConfigSchema**: `ZodObject`\<\{ `enabled`: `ZodDefault`\<`ZodBoolean`\>; `mode`: `ZodDefault`\<`ZodEnum`\<\[`"create"`, `"existing"`\]\>\>; `phoneNumber`: `ZodOptional`\<`ZodString`\>; `areaCode`: `ZodOptional`\<`ZodString`\>; `countryCode`: `ZodDefault`\<`ZodString`\>; `messagingProfileName`: `ZodDefault`\<`ZodString`\>; `messagingProfileId`: `ZodOptional`\<`ZodString`\>; `testPhone`: `ZodOptional`\<`ZodString`\>; \}, `"strip"`, `ZodTypeAny`, \{ `enabled`: `boolean`; `mode`: `"create"` \| `"existing"`; `phoneNumber?`: `string`; `areaCode?`: `string`; `countryCode`: `string`; `messagingProfileName`: `string`; `messagingProfileId?`: `string`; `testPhone?`: `string`; \}, \{ `enabled?`: `boolean`; `mode?`: `"create"` \| `"existing"`; `phoneNumber?`: `string`; `areaCode?`: `string`; `countryCode?`: `string`; `messagingProfileName?`: `string`; `messagingProfileId?`: `string`; `testPhone?`: `string`; \}\>

Defined in: config/schema.ts:83
