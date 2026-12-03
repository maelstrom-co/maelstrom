---
editUrl: false
next: false
prev: false
title: "VoiceRecoveryFragment"
---

Defined in: packages/realtime/src/lib/realtime-session/realtime-session-memory.ts:42

A bounded excerpt of observed speech, never an invented complete turn.

## Properties

### connectionId

> `readonly` **connectionId**: `string`

Defined in: packages/realtime/src/lib/realtime-session/realtime-session-memory.ts:44

Unique local connection identity, including across provider recreation.

***

### endMs

> `readonly` **endMs**: `number`

Defined in: packages/realtime/src/lib/realtime-session/realtime-session-memory.ts:56

Exclusive provider timeline end, in milliseconds.

***

### id

> `readonly` **id**: `string`

Defined in: packages/realtime/src/lib/realtime-session/realtime-session-memory.ts:46

Provider-local fragment identity.

***

### role

> `readonly` **role**: `"user"` \| `"assistant"`

Defined in: packages/realtime/src/lib/realtime-session/realtime-session-memory.ts:48

Observed speaker role.

***

### startMs

> `readonly` **startMs**: `number`

Defined in: packages/realtime/src/lib/realtime-session/realtime-session-memory.ts:54

Inclusive provider timeline start, in milliseconds.

***

### text

> `readonly` **text**: `string`

Defined in: packages/realtime/src/lib/realtime-session/realtime-session-memory.ts:50

Exact observed text prefix, limited to 256 characters.

***

### truncated

> `readonly` **truncated**: `boolean`

Defined in: packages/realtime/src/lib/realtime-session/realtime-session-memory.ts:52

Whether text was omitted from this excerpt.
