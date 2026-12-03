---
editUrl: false
next: false
prev: false
title: "AgentRunChangeError"
---

> **AgentRunChangeError** = `object`

Defined in: packages/client/src/lib/orchestrator/agent-run-state.ts:63

A loop-driven UI change of an Agent Run that failed to plan or apply. It does
not end the run and can arrive after the run finished.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Properties

### changeId

> `readonly` **changeId**: `ChangeId` \| `null`

Defined in: packages/client/src/lib/orchestrator/agent-run-state.ts:68

The failed change, when the agent named one. It may name a change that no
applied UI change carried.

***

### code?

> `readonly` `optional` **code?**: `string`

Defined in: packages/client/src/lib/orchestrator/agent-run-state.ts:72

Machine-readable failure kind, when the agent sent one.

***

### message

> `readonly` **message**: `string`

Defined in: packages/client/src/lib/orchestrator/agent-run-state.ts:70

Human-readable failure description.
