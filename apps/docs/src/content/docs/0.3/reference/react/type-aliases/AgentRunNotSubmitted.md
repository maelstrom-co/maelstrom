---
editUrl: false
next: false
prev: false
title: "AgentRunNotSubmitted"
---

> **AgentRunNotSubmitted** = [`AgentRunBase`](/reference/react/type-aliases/agentrunbase/) & [`AgentRunNotAccepted`](/reference/react/type-aliases/agentrunnotaccepted/) & `object`

Defined in: packages/client/dist/lib/orchestrator/agent-run-state.d.ts:208

The input never left the client, so it had no side effect.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Type Declaration

### error

> `readonly` **error**: [`AgentRunError`](/reference/react/type-aliases/agentrunerror/)

Why the input was not sent.

### status

> `readonly` **status**: `"not_submitted"`

Discriminant, always `'not_submitted'`.
