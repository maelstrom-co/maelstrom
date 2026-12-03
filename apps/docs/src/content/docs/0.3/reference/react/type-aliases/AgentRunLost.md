---
editUrl: false
next: false
prev: false
title: "AgentRunLost"
---

> **AgentRunLost** = [`AgentRunBase`](/reference/react/type-aliases/agentrunbase/) & [`AgentRunAccepted`](/reference/react/type-aliases/agentrunaccepted/) \| [`AgentRunNotAccepted`](/reference/react/type-aliases/agentrunnotaccepted/) & `object`

Defined in: packages/client/dist/lib/orchestrator/agent-run-state.d.ts:197

The input or its Agent Run was lost, so its outcome is unknown and its side
effects may have happened. Never resend it automatically.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Type Declaration

### lostReason

> `readonly` **lostReason**: [`AgentRunLostReason`](/reference/react/type-aliases/agentrunlostreason/)

Why the input or run was lost.

### status

> `readonly` **status**: `"lost"`

Discriminant, always `'lost'`.
