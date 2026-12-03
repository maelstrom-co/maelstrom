---
editUrl: false
next: false
prev: false
title: "AgentRunNotSubmitted"
---

> **AgentRunNotSubmitted** = [`AgentRunBase`](/reference/client/type-aliases/agentrunbase/) & [`AgentRunNotAccepted`](/reference/client/type-aliases/agentrunnotaccepted/) & `object`

Defined in: packages/client/src/lib/orchestrator/agent-run-state.ts:242

The input never left the client, so it had no side effect.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Type Declaration

### error

> `readonly` **error**: [`AgentRunError`](/reference/client/type-aliases/agentrunerror/)

Why the input was not sent.

### status

> `readonly` **status**: `"not_submitted"`

Discriminant, always `'not_submitted'`.
