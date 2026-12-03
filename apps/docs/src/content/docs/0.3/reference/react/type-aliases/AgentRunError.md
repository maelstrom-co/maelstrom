---
editUrl: false
next: false
prev: false
title: "AgentRunError"
---

> **AgentRunError** = `object`

Defined in: packages/client/dist/lib/orchestrator/agent-run-state.d.ts:8

A failure reported for an Agent Run or the conversation.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Properties

### code?

> `readonly` `optional` **code?**: `string`

Defined in: packages/client/dist/lib/orchestrator/agent-run-state.d.ts:12

Machine-readable failure kind, when one is known.

***

### message

> `readonly` **message**: `string`

Defined in: packages/client/dist/lib/orchestrator/agent-run-state.d.ts:10

Human-readable failure description.
