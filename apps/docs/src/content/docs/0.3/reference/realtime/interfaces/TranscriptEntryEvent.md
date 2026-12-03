---
editUrl: false
next: false
prev: false
title: "TranscriptEntryEvent"
---

Defined in: packages/realtime/src/lib/realtime-session/session-event-bus.ts:86

A whole transcript entry: a legacy adapter transcript, or the fixed greeting
line when its playback started. Live fragments are
[TranscriptFragmentEvent](/reference/realtime/interfaces/transcriptfragmentevent/)s instead.

## Properties

### final

> `readonly` **final**: `boolean`

Defined in: packages/realtime/src/lib/realtime-session/session-event-bus.ts:94

Whether the provider marked the entry as final.

***

### role

> `readonly` **role**: `"user"` \| `"assistant"`

Defined in: packages/realtime/src/lib/realtime-session/session-event-bus.ts:90

Who spoke.

***

### text

> `readonly` **text**: `string`

Defined in: packages/realtime/src/lib/realtime-session/session-event-bus.ts:92

Transcript text as the adapter reported it.

***

### type

> `readonly` **type**: `"transcript.entry"`

Defined in: packages/realtime/src/lib/realtime-session/session-event-bus.ts:88

Discriminant.
