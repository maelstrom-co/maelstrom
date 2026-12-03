---
editUrl: false
next: false
prev: false
title: "ToolLaterOutcomeEvent"
---

Defined in: packages/realtime/src/lib/realtime-session/session-event-bus.ts:210

Admission or application evidence for a `submit_intent` request.

## Properties

### callId

> `readonly` **callId**: `ToolCallId`

Defined in: packages/realtime/src/lib/realtime-session/session-event-bus.ts:214

Local correlation identity of the request.

***

### intent

> `readonly` **intent**: `string`

Defined in: packages/realtime/src/lib/realtime-session/session-event-bus.ts:216

Requested natural-language intent.

***

### summary?

> `readonly` `optional` **summary?**: `string`

Defined in: packages/realtime/src/lib/realtime-session/session-event-bus.ts:218

Bounded application evidence; absence does not mean success.

***

### type

> `readonly` **type**: [`ToolLaterOutcomeType`](/reference/realtime/type-aliases/toollateroutcometype/)

Defined in: packages/realtime/src/lib/realtime-session/session-event-bus.ts:212

Discriminant. `tool.unconfirmed` means the application result is unknown.
