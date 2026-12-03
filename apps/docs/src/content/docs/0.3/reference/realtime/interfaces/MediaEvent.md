---
editUrl: false
next: false
prev: false
title: "MediaEvent"
---

Defined in: packages/realtime/src/lib/realtime-session/session-event-bus.ts:98

Adapter media evidence, relayed only after the session fenced stale connections.

## Properties

### generation

> `readonly` **generation**: `number`

Defined in: packages/realtime/src/lib/realtime-session/session-event-bus.ts:102

Connection generation the evidence belongs to.

***

### media

> `readonly` **media**: `Partial`\<`VoiceMediaObservation`\>

Defined in: packages/realtime/src/lib/realtime-session/session-event-bus.ts:104

Changed media fields only; absent fields keep their previous value.

***

### type

> `readonly` **type**: `"media"`

Defined in: packages/realtime/src/lib/realtime-session/session-event-bus.ts:100

Discriminant.
