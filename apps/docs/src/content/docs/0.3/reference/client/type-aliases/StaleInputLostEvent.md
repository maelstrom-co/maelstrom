---
editUrl: false
next: false
prev: false
title: "StaleInputLostEvent"
---

> **StaleInputLostEvent** = `object`

Defined in: packages/client/src/lib/orchestrator/conversation-event.types.ts:131

An input stayed silent before the agent accepted it into a run. Late events
for the input may still arrive and are delivered.

## Properties

### inputId

> **inputId**: [`MessageId`](/reference/client/type-aliases/messageid/)

Defined in: packages/client/src/lib/orchestrator/conversation-event.types.ts:137

The input that never started a run.

***

### reason

> **reason**: `"stale_run"`

Defined in: packages/client/src/lib/orchestrator/conversation-event.types.ts:135

Always `'stale_run'`.

***

### runId?

> `optional` **runId?**: `never`

Defined in: packages/client/src/lib/orchestrator/conversation-event.types.ts:139

Never set, no run was accepted yet.

***

### type

> **type**: `"conversation_lost"`

Defined in: packages/client/src/lib/orchestrator/conversation-event.types.ts:133

Discriminant, always `'conversation_lost'`.
