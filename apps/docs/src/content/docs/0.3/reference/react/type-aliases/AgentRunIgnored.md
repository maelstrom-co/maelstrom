---
editUrl: false
next: false
prev: false
title: "AgentRunIgnored"
---

> **AgentRunIgnored** = [`AgentRunBase`](/reference/react/type-aliases/agentrunbase/) & `object`

Defined in: packages/client/dist/lib/orchestrator/agent-run-state.d.ts:164

The agent accepted the input as noise and started no Agent Run.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Type Declaration

### ack

> `readonly` **ack**: `string`

The short acknowledgement the agent sent on acceptance.

### disposition

> `readonly` **disposition**: `"noise"`

Always `'noise'`.

### runId

> `readonly` **runId**: `null`

Always `null`, no run starts for noise.

### status

> `readonly` **status**: `"ignored"`

Discriminant, always `'ignored'`.
