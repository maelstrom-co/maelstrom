---
editUrl: false
next: false
prev: false
title: "AgentRunPending"
---

> **AgentRunPending** = [`AgentRunBase`](/reference/react/type-aliases/agentrunbase/) & [`AgentRunNotAccepted`](/reference/react/type-aliases/agentrunnotaccepted/) & `object`

Defined in: packages/client/dist/lib/orchestrator/agent-run-state.d.ts:125

The input was sent and the agent has not accepted it yet.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Type Declaration

### status

> `readonly` **status**: `"pending"`

Discriminant, always `'pending'`.
