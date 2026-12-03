---
editUrl: false
next: false
prev: false
title: "AgentRunFailed"
---

> **AgentRunFailed** = [`AgentRunBase`](/reference/client/type-aliases/agentrunbase/) & [`AgentRunAccepted`](/reference/client/type-aliases/agentrunaccepted/) \| [`AgentRunNotAccepted`](/reference/client/type-aliases/agentrunnotaccepted/) & `object`

Defined in: packages/client/src/lib/orchestrator/agent-run-state.ts:210

The agent rejected the input or its Agent Run ended without reaching its
goal. A rejected input was never accepted.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Type Declaration

### error

> `readonly` **error**: [`AgentRunError`](/reference/client/type-aliases/agentrunerror/)

Why the input or run failed.

### outcome

> `readonly` **outcome**: [`AgentRunOutcome`](/reference/client/type-aliases/agentrunoutcome/) \| `null`

How the run ended, when the agent reported a run ending. `null` when
the agent rejected the input.

### status

> `readonly` **status**: `"failed"`

Discriminant, always `'failed'`.
