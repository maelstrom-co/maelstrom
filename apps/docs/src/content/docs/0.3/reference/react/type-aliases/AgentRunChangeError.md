---
editUrl: false
next: false
prev: false
title: "AgentRunChangeError"
---

> **AgentRunChangeError** = `object`

Defined in: packages/client/dist/lib/orchestrator/agent-run-state.d.ts:47

A loop-driven UI change of an Agent Run that failed to plan or apply. It does
not end the run and can arrive after the run finished.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Properties

### changeId

> `readonly` **changeId**: [`ChangeId`](/reference/react/type-aliases/changeid/) \| `null`

Defined in: packages/client/dist/lib/orchestrator/agent-run-state.d.ts:52

The failed change, when the agent named one. It may name a change that no
applied UI change carried.

***

### code?

> `readonly` `optional` **code?**: `string`

Defined in: packages/client/dist/lib/orchestrator/agent-run-state.d.ts:56

Machine-readable failure kind, when the agent sent one.

***

### message

> `readonly` **message**: `string`

Defined in: packages/client/dist/lib/orchestrator/agent-run-state.d.ts:54

Human-readable failure description.
