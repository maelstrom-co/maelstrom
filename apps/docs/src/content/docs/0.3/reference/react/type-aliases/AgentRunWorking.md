---
editUrl: false
next: false
prev: false
title: "AgentRunWorking"
---

> **AgentRunWorking** = [`AgentRunBase`](/reference/react/type-aliases/agentrunbase/) & [`AgentRunAccepted`](/reference/react/type-aliases/agentrunaccepted/) & `object`

Defined in: packages/client/dist/lib/orchestrator/agent-run-state.d.ts:134

The agent accepted the input and its Agent Run is working.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Type Declaration

### status

> `readonly` **status**: `"working"`

Discriminant, always `'working'`.
