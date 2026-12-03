---
editUrl: false
next: false
prev: false
title: "ConversationEndedEvent"
---

> **ConversationEndedEvent** = `object`

Defined in: packages/client/src/lib/orchestrator/conversation-event.types.ts:99

The conversation ended with its transport or connector. No further events
arrive from that session.

## Properties

### inputId?

> `optional` **inputId?**: `never`

Defined in: packages/client/src/lib/orchestrator/conversation-event.types.ts:107

Never set, no run or input is named for this reason.

***

### reason

> **reason**: `"disconnected"` \| `"connector_replaced"`

Defined in: packages/client/src/lib/orchestrator/conversation-event.types.ts:103

Why the conversation ended.

***

### runId?

> `optional` **runId?**: `never`

Defined in: packages/client/src/lib/orchestrator/conversation-event.types.ts:105

Never set, no run or input is named for this reason.

***

### type

> **type**: `"conversation_lost"`

Defined in: packages/client/src/lib/orchestrator/conversation-event.types.ts:101

Discriminant, always `'conversation_lost'`.
