---
editUrl: false
next: false
prev: false
title: "AgentRunsSnapshot"
---

> **AgentRunsSnapshot** = `object`

Defined in: packages/client/dist/lib/orchestrator/agent-run-state.d.ts:237

Agent Run state of one Orchestrator, folded from its agent events.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Properties

### error

> `readonly` **error**: [`AgentRunError`](/reference/react/type-aliases/agentrunerror/) \| `null`

Defined in: packages/client/dist/lib/orchestrator/agent-run-state.d.ts:246

The latest failure not tied to any input or run. Cleared when the next
input is sent.

***

### run

> `readonly` **run**: [`AgentRunState`](/reference/react/type-aliases/agentrunstate/) \| `null`

Defined in: packages/client/dist/lib/orchestrator/agent-run-state.d.ts:239

The run of the most recently sent input.

***

### runs

> `readonly` **runs**: readonly [`AgentRunState`](/reference/react/type-aliases/agentrunstate/)[]

Defined in: packages/client/dist/lib/orchestrator/agent-run-state.d.ts:241

Known runs, oldest first, capped at the 20 most recent inputs.
