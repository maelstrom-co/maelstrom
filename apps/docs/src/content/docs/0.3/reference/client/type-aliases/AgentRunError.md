---
editUrl: false
next: false
prev: false
title: "AgentRunError"
---

> **AgentRunError** = `object`

Defined in: packages/client/src/lib/orchestrator/agent-run-state.ts:21

A failure reported for an Agent Run or the conversation.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Properties

### code?

> `readonly` `optional` **code?**: `string`

Defined in: packages/client/src/lib/orchestrator/agent-run-state.ts:25

Machine-readable failure kind, when one is known.

***

### message

> `readonly` **message**: `string`

Defined in: packages/client/src/lib/orchestrator/agent-run-state.ts:23

Human-readable failure description.
