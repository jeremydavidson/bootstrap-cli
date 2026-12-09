[**@crossingcontour/bootstrap-cli**](../../../README.md)

***

[@crossingcontour/bootstrap-cli](../../../README.md) / [adapters/base](../README.md) / ServiceAdapter

# Interface: ServiceAdapter\<TConfig, TSecrets\>

Defined in: [adapters/base.ts:13](https://github.com/jeremydavidson/bootstrap-cli/blob/ef8205a1d16e51232cedb8f0243e95aa80055908/src/adapters/base.ts#L13)

Shared contract every third-party integration adapter must implement.

## Type Parameters

### TConfig

`TConfig`

### TSecrets

`TSecrets`

## Properties

### id

> `readonly` **id**: `string`

Defined in: [adapters/base.ts:14](https://github.com/jeremydavidson/bootstrap-cli/blob/ef8205a1d16e51232cedb8f0243e95aa80055908/src/adapters/base.ts#L14)

***

### name

> `readonly` **name**: `string`

Defined in: [adapters/base.ts:15](https://github.com/jeremydavidson/bootstrap-cli/blob/ef8205a1d16e51232cedb8f0243e95aa80055908/src/adapters/base.ts#L15)

***

### category

> `readonly` **category**: `"observability"` \| `"email"` \| `"sms"` \| `"analytics"` \| `"database"` \| `"uptime"`

Defined in: [adapters/base.ts:16](https://github.com/jeremydavidson/bootstrap-cli/blob/ef8205a1d16e51232cedb8f0243e95aa80055908/src/adapters/base.ts#L16)

***

### packages

> `readonly` **packages**: `string`[]

Defined in: [adapters/base.ts:17](https://github.com/jeremydavidson/bootstrap-cli/blob/ef8205a1d16e51232cedb8f0243e95aa80055908/src/adapters/base.ts#L17)

***

### promptTokenBeforeOptions?

> `readonly` `optional` **promptTokenBeforeOptions?**: `boolean`

Defined in: [adapters/base.ts:23](https://github.com/jeremydavidson/bootstrap-cli/blob/ef8205a1d16e51232cedb8f0243e95aa80055908/src/adapters/base.ts#L23)

When true, the CLI asks for the master token before promptOptions so the
adapter can verify existing vendor resources during interactive setup.

## Methods

### promptOptions()

> **promptOptions**(`context?`): `Promise`\<`TConfig`\>

Defined in: [adapters/base.ts:28](https://github.com/jeremydavidson/bootstrap-cli/blob/ef8205a1d16e51232cedb8f0243e95aa80055908/src/adapters/base.ts#L28)

Prompt for service-specific parameters during interactive mode.

#### Parameters

##### context?

[`PromptOptionsContext`](PromptOptionsContext.md)

#### Returns

`Promise`\<`TConfig`\>

***

### provision()

> **provision**(`config`, `masterToken`): `Promise`\<`TSecrets`\>

Defined in: [adapters/base.ts:33](https://github.com/jeremydavidson/bootstrap-cli/blob/ef8205a1d16e51232cedb8f0243e95aa80055908/src/adapters/base.ts#L33)

Provision resources via vendor REST API.

#### Parameters

##### config

`TConfig`

##### masterToken

`string`

#### Returns

`Promise`\<`TSecrets`\>

***

### injectCode()

> **injectCode**(`targetDir`, `secrets`, `config`): `Promise`\<`void`\>

Defined in: [adapters/base.ts:38](https://github.com/jeremydavidson/bootstrap-cli/blob/ef8205a1d16e51232cedb8f0243e95aa80055908/src/adapters/base.ts#L38)

Install dependencies, create config files, update AST/providers, write .env.

#### Parameters

##### targetDir

`string`

##### secrets

`TSecrets`

##### config

`TConfig`

#### Returns

`Promise`\<`void`\>

***

### validate()

> **validate**(`secrets`, `config`): `Promise`\<\{ `success`: `boolean`; `details`: `string`; \}\>

Defined in: [adapters/base.ts:43](https://github.com/jeremydavidson/bootstrap-cli/blob/ef8205a1d16e51232cedb8f0243e95aa80055908/src/adapters/base.ts#L43)

Send synthetic events and verify receipt via vendor API.

#### Parameters

##### secrets

`TSecrets`

##### config

`TConfig`

#### Returns

`Promise`\<\{ `success`: `boolean`; `details`: `string`; \}\>

***

### getWalkthroughData()

> **getWalkthroughData**(`secrets`, `config`): `Promise`\<\{ `resourceName`: `string`; `dashboardUrl`: `string`; `liveStatus`: `Record`\<`string`, `unknown`\>; \}\>

Defined in: [adapters/base.ts:48](https://github.com/jeremydavidson/bootstrap-cli/blob/ef8205a1d16e51232cedb8f0243e95aa80055908/src/adapters/base.ts#L48)

Fetch live resource status/metrics for the post-implementation walkthrough.

#### Parameters

##### secrets

`TSecrets`

##### config

`TConfig`

#### Returns

`Promise`\<\{ `resourceName`: `string`; `dashboardUrl`: `string`; `liveStatus`: `Record`\<`string`, `unknown`\>; \}\>
