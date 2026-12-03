---
editUrl: false
next: false
prev: false
title: "AgentRunBase"
---

> **AgentRunBase** = `object`

Defined in: packages/client/dist/lib/orchestrator/agent-run-state.d.ts:74

Fields every Agent Run state carries, whatever its status.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Properties

### changeErrors

> `readonly` **changeErrors**: readonly [`AgentRunChangeError`](/reference/react/type-aliases/agentrunchangeerror/)[]

Defined in: packages/client/dist/lib/orchestrator/agent-run-state.d.ts:92

Failed UI changes of the run in arrival order, kept apart from `changes`
because their change may never have been applied.

***

### changes

> `readonly` **changes**: readonly [`AgentRunChange`](/reference/react/type-aliases/agentrunchange/)[]

Defined in: packages/client/dist/lib/orchestrator/agent-run-state.d.ts:87

Applied UI changes in arrival order.

***

### inputId

> `readonly` **inputId**: [`MessageId`](/reference/react/type-aliases/messageid/)

Defined in: packages/client/dist/lib/orchestrator/agent-run-state.d.ts:76

The input that started the run, as returned by `sendMessage`.

***

### placeholder

> `readonly` **placeholder**: `string` \| `null`

Defined in: packages/client/dist/lib/orchestrator/agent-run-state.d.ts:78

The latest placeholder text to show while the agent works.

***

### reply

> `readonly` **reply**: `string`

Defined in: packages/client/dist/lib/orchestrator/agent-run-state.d.ts:83

Streamed text of the current model turn, replaced by the final reply when
the run finishes with one.

***

### turnId

> `readonly` **turnId**: `string` \| `null`

Defined in: packages/client/dist/lib/orchestrator/agent-run-state.d.ts:85

The model turn the streamed reply belongs to.
