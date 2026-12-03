---
editUrl: false
next: false
prev: false
title: "AgentRunWorking"
---

> **AgentRunWorking** = [`AgentRunBase`](/reference/client/type-aliases/agentrunbase/) & [`AgentRunAccepted`](/reference/client/type-aliases/agentrunaccepted/) & `object`

Defined in: packages/client/src/lib/orchestrator/agent-run-state.ts:157

The agent accepted the input and its Agent Run is working.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Type Declaration

### status

> `readonly` **status**: `"working"`

Discriminant, always `'working'`.
