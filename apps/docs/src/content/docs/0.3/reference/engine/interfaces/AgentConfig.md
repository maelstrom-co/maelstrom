---
editUrl: false
next: false
prev: false
title: "AgentConfig"
---

Defined in: packages/engine/src/lib/agent-session/agent-config.ts:65

The `agent` slot of the Engine config. When present, utterances run as
Agent Runs that call the configured tools. Read once when the Engine is
created.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Properties

### budgets?

> `readonly` `optional` **budgets?**: `Partial`\<[`AgentRunBudgets`](/reference/engine/interfaces/agentrunbudgets/)\> \| [`AgentBudgetResolver`](/reference/engine/type-aliases/agentbudgetresolver/)

Defined in: packages/engine/src/lib/agent-session/agent-config.ts:93

Caps for each run, as static values or a resolver called once per run.
Fields left out default to 12 turns, 120,000 ms, 100,000
tokens and 24 tool calls. Every value must be a
non-negative integer. `maxTokens` and `maxElapsedMs` also accept
`Infinity`, which removes that cap. `maxTurns` and `maxToolCalls` must
stay finite, so every run keeps a hard bound on its loop. Any other
field is rejected, so a misspelled cap fails instead of falling back to
its default. Static values are validated when the Engine is created.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### instructions?

> `readonly` `optional` **instructions?**: `string`

Defined in: packages/engine/src/lib/agent-session/agent-config.ts:77

System instructions sent with every model turn. Defaults to an empty
string. The Engine appends a capability index of the utterance Chart's
Vessels when the Chart has any.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### model

> `readonly` **model**: `AnyTextAdapter` \| [`AgentModelFactory`](/reference/engine/type-aliases/agentmodelfactory/)

Defined in: packages/engine/src/lib/agent-session/agent-config.ts:71

The text adapter serving every run, or a factory that picks one per run.
A value of type `function` is treated as a factory. Any other value must
be an object with a `chatStream` method, or Engine creation throws.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### retry?

> `readonly` `optional` **retry?**: `object`

Defined in: packages/engine/src/lib/agent-session/agent-config.ts:95

Rate-limit retry for each model call. Defaults to no retry.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

#### maxRetries

> **maxRetries**: `number`

Extra model calls after the first, for each model call of the run. `0`
means no retry. The provider SDK does its own retries first, from the
`maxRetries` of the adapter config.

#### maxWaitMs?

> `optional` **maxWaitMs?**: `number`

Longest wait time to accept, in milliseconds. Default 60 000.

***

### tools?

> `readonly` `optional` **tools?**: readonly [`RegistrableServerTool`](/reference/engine/interfaces/registrableservertool/)[]

Defined in: packages/engine/src/lib/agent-session/agent-config.ts:82

The Server Tools the model may call. Defaults to none. Every tool must
define `summarize`, and names must be unique, or Engine creation throws.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::
