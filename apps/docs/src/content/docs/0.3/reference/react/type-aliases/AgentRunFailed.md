---
editUrl: false
next: false
prev: false
title: "AgentRunFailed"
---

> **AgentRunFailed** = [`AgentRunBase`](/reference/react/type-aliases/agentrunbase/) & [`AgentRunAccepted`](/reference/react/type-aliases/agentrunaccepted/) \| [`AgentRunNotAccepted`](/reference/react/type-aliases/agentrunnotaccepted/) & `object`

Defined in: packages/client/dist/lib/orchestrator/agent-run-state.d.ts:180

The agent rejected the input or its Agent Run ended without reaching its
goal. A rejected input was never accepted.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Type Declaration

### error

> `readonly` **error**: [`AgentRunError`](/reference/react/type-aliases/agentrunerror/)

Why the input or run failed.

### outcome

> `readonly` **outcome**: [`AgentRunOutcome`](/reference/react/type-aliases/agentrunoutcome/) \| `null`

How the run ended, when the agent reported a run ending. `null` when
the agent rejected the input.

### status

> `readonly` **status**: `"failed"`

Discriminant, always `'failed'`.
