---
editUrl: false
next: false
prev: false
title: "StaleRunLostEvent"
---

> **StaleRunLostEvent** = `object`

Defined in: packages/client/src/lib/orchestrator/conversation-event.types.ts:116

An accepted Agent Run went silent. Late events for the run may still arrive
and are delivered.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Properties

### inputId?

> `optional` **inputId?**: `never`

Defined in: packages/client/src/lib/orchestrator/conversation-event.types.ts:124

Never set, the run was already accepted.

***

### reason

> **reason**: `"stale_run"`

Defined in: packages/client/src/lib/orchestrator/conversation-event.types.ts:120

Always `'stale_run'`.

***

### runId

> **runId**: `RunId`

Defined in: packages/client/src/lib/orchestrator/conversation-event.types.ts:122

The Agent Run that stayed silent.

***

### type

> **type**: `"conversation_lost"`

Defined in: packages/client/src/lib/orchestrator/conversation-event.types.ts:118

Discriminant, always `'conversation_lost'`.
