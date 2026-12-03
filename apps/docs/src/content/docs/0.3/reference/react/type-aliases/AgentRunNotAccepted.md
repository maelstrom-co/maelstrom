---
editUrl: false
next: false
prev: false
title: "AgentRunNotAccepted"
---

> **AgentRunNotAccepted** = `object`

Defined in: packages/client/dist/lib/orchestrator/agent-run-state.d.ts:112

Acceptance fields of an input the agent has not accepted.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Properties

### ack

> `readonly` **ack**: `null`

Defined in: packages/client/dist/lib/orchestrator/agent-run-state.d.ts:118

Always `null`, the agent has not acknowledged the input.

***

### disposition

> `readonly` **disposition**: `null`

Defined in: packages/client/dist/lib/orchestrator/agent-run-state.d.ts:116

Always `null`, the agent has not decided how to handle the input.

***

### runId

> `readonly` **runId**: `null`

Defined in: packages/client/dist/lib/orchestrator/agent-run-state.d.ts:114

Always `null`, no run handles the input yet.
