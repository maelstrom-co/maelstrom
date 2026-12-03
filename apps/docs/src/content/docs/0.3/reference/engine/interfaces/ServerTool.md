---
editUrl: false
next: false
prev: false
title: "ServerTool"
---

Defined in: packages/engine/src/lib/agent-session/server-tool.ts:56

A tool the model can call, executed inside the Engine process.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Type Parameters

### Input

`Input`

### Output

`Output`

## Properties

### approval

> `readonly` **approval**: `"never"`

Defined in: packages/engine/src/lib/agent-session/server-tool.ts:70

Defaults to `never` when declared through `serverTool`.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### description

> `readonly` **description**: `string`

Defined in: packages/engine/src/lib/agent-session/server-tool.ts:60

Description shown to the model.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### input

> `readonly` **input**: `ZodType`\<`Input`\>

Defined in: packages/engine/src/lib/agent-session/server-tool.ts:62

Schema the model's arguments are validated against. Must be pure and deterministic because it may be evaluated more than once per call.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### locus

> `readonly` **locus**: `"server"`

Defined in: packages/engine/src/lib/agent-session/server-tool.ts:66

Always `server`.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### name

> `readonly` **name**: `string`

Defined in: packages/engine/src/lib/agent-session/server-tool.ts:58

Name the model calls the tool by. Must match `^[A-Za-z0-9_-]{1,64}$`.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### output

> `readonly` **output**: `ZodType`\<`Output`\>

Defined in: packages/engine/src/lib/agent-session/server-tool.ts:64

Schema the tool's result is validated against. Must be pure and deterministic because it may be evaluated more than once per call.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### sideEffect

> `readonly` **sideEffect**: `"idempotent"` \| `"read_only"` \| `"non_idempotent"`

Defined in: packages/engine/src/lib/agent-session/server-tool.ts:68

Defaults to `non_idempotent` when declared through `serverTool`.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Methods

### execute()

> **execute**(`input`, `ctx`): `Promise`\<`Output`\>

Defined in: packages/engine/src/lib/agent-session/server-tool.ts:72

Runs the tool. Mutating tools must check `ctx.signal` before any side effect.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

#### Parameters

##### input

`Input`

##### ctx

[`ServerToolContext`](/reference/engine/interfaces/servertoolcontext/)

#### Returns

`Promise`\<`Output`\>

***

### summarize()

> **summarize**(`output`): `string`

Defined in: packages/engine/src/lib/agent-session/server-tool.ts:74

Pure, synchronous, user-safe one-line description of a result.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

#### Parameters

##### output

`Output`

#### Returns

`string`
