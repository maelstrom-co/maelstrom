---
editUrl: false
next: false
prev: false
title: "AgentRunAccepted"
---

> **AgentRunAccepted** = `object`

Defined in: packages/client/dist/lib/orchestrator/agent-run-state.d.ts:99

Acceptance fields of an input the agent accepted into an Agent Run.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Properties

### ack

> `readonly` **ack**: `string`

Defined in: packages/client/dist/lib/orchestrator/agent-run-state.d.ts:105

The short acknowledgement the agent sent on acceptance.

***

### disposition

> `readonly` **disposition**: `Exclude`\<`AgentDisposition`, `"noise"`\>

Defined in: packages/client/dist/lib/orchestrator/agent-run-state.d.ts:103

How the agent decided to handle the input.

***

### runId

> `readonly` **runId**: [`RunId`](/reference/react/type-aliases/runid/)

Defined in: packages/client/dist/lib/orchestrator/agent-run-state.d.ts:101

The Agent Run that handles the input.
