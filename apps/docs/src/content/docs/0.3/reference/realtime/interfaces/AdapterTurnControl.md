---
editUrl: false
next: false
prev: false
title: "AdapterTurnControl"
---

Defined in: packages/realtime/src/lib/realtime-session/provider-adapter.types.ts:147

Manual turn-boundary control. An adapter exposes it whenever it can do
manual turns on the current connection, in either mode; the retained
`turnMode` alone says which mode is active. `startTurn` opens the mic / STT
stream, while `endTurn` flushes or mutes it. An adapter may expose or replace
this control dynamically, for example when automatic detection degrades;
adapters that cannot do manual turns on a connection omit it.

An implementation decides what starting and ending a turn means; for example,
it may unmute a microphone, open an STT stream, or flush buffered audio.
Depending on the provider, calls while disconnected or with no captured
audio may be no-ops, and an empty turn may produce no transcript.
Operational failures may arrive as adapter error events while these promises
resolve. For a fatal [RealtimeVoiceError](/reference/realtime/classes/realtimevoiceerror/), `RealtimeSession` exposes
`state === 'error'` and preserves the cause in `lastError`, so consumers must
observe both values.
OpenAIAdapter omits `turnControl` because OpenAI Realtime owns turn
detection. `OpenAILiveAdapter` exposes it with `setTurnMode` on every
established connection, gating microphone capture without forcing a reply.

Invariant: `RealtimeSession` NEVER calls these methods — they exist purely
for the binding/UI layer to drive. The session stays agnostic to whether a
provider is push-to-talk; only the surface that renders controls acts on
this capability.

## Methods

### endTurn()

> **endTurn**(): `Promise`\<`void`\>

Defined in: packages/realtime/src/lib/realtime-session/provider-adapter.types.ts:151

Request the provider-defined end of a turn; an empty turn may produce no transcript.

#### Returns

`Promise`\<`void`\>

***

### setTurnMode()?

> `optional` **setTurnMode**(`mode`): `Promise`\<`void`\>

Defined in: packages/realtime/src/lib/realtime-session/provider-adapter.types.ts:159

Switches the current connection between manual and automatic turns
without reconnecting. Present only while the connection can change mode;
absent means the current mode is the only one available. The adapter
reports the new mode with a `turn_mode` event, and a request for the
active mode is a no-op.

#### Parameters

##### mode

[`TurnMode`](/reference/realtime/type-aliases/turnmode/)

#### Returns

`Promise`\<`void`\>

***

### startTurn()

> **startTurn**(): `Promise`\<`void`\>

Defined in: packages/realtime/src/lib/realtime-session/provider-adapter.types.ts:149

Request the provider-defined start of a user turn; this may be a no-op.

#### Returns

`Promise`\<`void`\>
