---
editUrl: false
next: false
prev: false
title: "ProcessingEvent"
---

Defined in: packages/realtime/src/lib/realtime-session/session-event-bus.ts:108

Adapter processing state evidence, relayed only after the session fenced stale connections.

## Properties

### generation

> `readonly` **generation**: `number`

Defined in: packages/realtime/src/lib/realtime-session/session-event-bus.ts:112

Connection generation the evidence belongs to.

***

### processing

> `readonly` **processing**: `"standby"` \| `"active"`

Defined in: packages/realtime/src/lib/realtime-session/session-event-bus.ts:114

Whether provider processing is active or on standby.

***

### type

> `readonly` **type**: `"processing"`

Defined in: packages/realtime/src/lib/realtime-session/session-event-bus.ts:110

Discriminant.
