---
editUrl: false
next: false
prev: false
title: "AgentRunFinished"
---

> **AgentRunFinished** = [`AgentRunBase`](/reference/client/type-aliases/agentrunbase/) & [`AgentRunAccepted`](/reference/client/type-aliases/agentrunaccepted/) & `object`

Defined in: packages/client/src/lib/orchestrator/agent-run-state.ts:180

The Agent Run ended as intended. Its UI changes may still be applying, and
a failed loop-driven UI change can still arrive in `changeErrors`.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Type Declaration

### outcome

> `readonly` **outcome**: [`AgentRunOutcome`](/reference/client/type-aliases/agentrunoutcome/)

How the run ended.

### status

> `readonly` **status**: `"finished"`

Discriminant, always `'finished'`.
