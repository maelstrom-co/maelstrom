---
editUrl: false
next: false
prev: false
title: "OpenAILiveTransport"
---

Defined in: packages/realtime-openai-live/src/live-transport.ts:164

Explicit WebRTC transport with L1 continuous observations. Managed function
execution and Maelstrom grounding belong to a separate integration. Finish
required Responses function outputs before calling disconnect: session.close
rejects later commands. This transport never reconnects or replays commands.

## Implements

- `RealtimeTransportAdapter`\<`LiveSessionConfig`\>

## Constructors

### Constructor

> **new OpenAILiveTransport**(`options`): `OpenAILiveTransport`

Defined in: packages/realtime-openai-live/src/live-transport.ts:218

Creates an inert transport. No media or billed session starts until connect.

#### Parameters

##### options

[`LiveTransportOptions`](/reference/realtime-openai-live/interfaces/livetransportoptions/)

#### Returns

`OpenAILiveTransport`

## Properties

### diagnostics

> `readonly` **diagnostics**: `AdapterDiagnosticSource`

Defined in: packages/realtime-openai-live/src/live-transport.ts:167

Optional projected native evidence; subscribing never starts media or transport work.

#### Implementation of

`RealtimeTransportAdapter.diagnostics`

***

### observations

> `readonly` **observations**: `AdapterVoiceObservations`

Defined in: packages/realtime-openai-live/src/live-transport.ts:193

Optional continuous evidence channel; transcript fragments never imply final turns.

#### Implementation of

`RealtimeTransportAdapter.observations`

***

### playbackControl

> `readonly` **playbackControl**: `AdapterPlaybackControl`

Defined in: packages/realtime-openai-live/src/live-transport.ts:203

Provider-neutral playback-recovery capability backed by transport playback state.

#### Implementation of

`RealtimeTransportAdapter.playbackControl`

## Methods

### activateAudio()

> **activateAudio**(): `Promise`\<`void`\>

Defined in: packages/realtime-openai-live/src/live-transport.ts:313

Retries output playback within a user action. Resolution means play acceptance, not audible delivery.

#### Returns

`Promise`\<`void`\>

***

### connect()

> **connect**(`session`): `Promise`\<`void`\>

Defined in: packages/realtime-openai-live/src/live-transport.ts:268

Starts microphone acquisition within the caller's user activation; concurrent starts share one attempt.

#### Parameters

##### session

`LiveSessionConfig`

#### Returns

`Promise`\<`void`\>

#### Implementation of

`RealtimeTransportAdapter.connect`

***

### disconnect()

> **disconnect**(): `Promise`\<`void`\>

Defined in: packages/realtime-openai-live/src/live-transport.ts:404

Stops participation promptly, then drains session.closed for a bounded interval. Never waits for host tool work.

#### Returns

`Promise`\<`void`\>

#### Implementation of

`RealtimeTransportAdapter.disconnect`

***

### endTurn()

> **endTurn**(): `void`

Defined in: packages/realtime-openai-live/src/live-transport.ts:331

Closes the microphone to end a manual turn. No-op unless connected in manual turn mode.

#### Returns

`void`

***

### getAudioStreams()

> **getAudioStreams**(): `AdapterAudioStreams`

Defined in: packages/realtime-openai-live/src/live-transport.ts:262

Returns current streams for metering; local participation disappears immediately on stop.

#### Returns

`AdapterAudioStreams`

#### Implementation of

`RealtimeTransportAdapter.getAudioStreams`

***

### getSnapshot()

> **getSnapshot**(): [`LiveTransportSnapshot`](/reference/realtime-openai-live/interfaces/livetransportsnapshot/)

Defined in: packages/realtime-openai-live/src/live-transport.ts:235

Returns detached lifecycle and final provider evidence; native fields cannot mutate transport state.

#### Returns

[`LiveTransportSnapshot`](/reference/realtime-openai-live/interfaces/livetransportsnapshot/)

***

### on()

> **on**(`handler`): () => `void`

Defined in: packages/realtime-openai-live/src/live-transport.ts:246

Subscribes to legacy lifecycle events without fabricating turn activity.

#### Parameters

##### handler

(`event`) => `void`

#### Returns

() => `void`

#### Implementation of

`RealtimeTransportAdapter.on`

***

### onServerEvent()

> **onServerEvent**(`handler`): () => `void`

Defined in: packages/realtime-openai-live/src/live-transport.ts:253

Subscribes to validated native envelopes. Nested Responses payloads require consumer validation.

#### Parameters

##### handler

(`event`, `generation`) => `void`

#### Returns

() => `void`

***

### send()

> **send**(`command`, `generation`, `contextKind?`): `void`

Defined in: packages/realtime-openai-live/src/live-transport.ts:371

Submits one command only to the supplied generation. There is no queue, retry, or success acknowledgment.

#### Parameters

##### command

`LiveCommand`

##### generation

`number`

##### contextKind?

[`LiveContextKind`](/reference/realtime-openai-live/type-aliases/livecontextkind/)

#### Returns

`void`

***

### setInputEnabled()

> **setInputEnabled**(`enabled`): `void`

Defined in: packages/realtime-openai-live/src/live-transport.ts:359

Mutes or unmutes local microphone tracks without affecting connection, delegation, or playback. In manual turn mode, enabling input opens the microphone only while a turn is active. A request made while no connection exists applies to the next `connect()` and is dropped by `disconnect()`.

#### Parameters

##### enabled

`boolean`

#### Returns

`void`

***

### setTurnMode()

> **setTurnMode**(`mode`): `void`

Defined in: packages/realtime-openai-live/src/live-transport.ts:346

Switches the established connection between manual and automatic turns
without reconnecting, then emits `turn_mode`. Manual mode closes the
microphone until the next [OpenAILiveTransport.startTurn](/reference/realtime-openai-live/classes/openailivetransport/#startturn), and
automatic mode reopens it unless input is muted. No-op while
disconnected, closing, or already in the requested mode. The next
connection starts in the configured mode.

#### Parameters

##### mode

`TurnMode`

#### Returns

`void`

***

### startTurn()

> **startTurn**(): `void`

Defined in: packages/realtime-openai-live/src/live-transport.ts:323

Opens the microphone for a manual turn unless input is muted, in which case it opens when input is re-enabled during the turn. No-op unless connected in manual turn mode.

#### Returns

`void`

***

### subscribe()

> **subscribe**(`handler`): () => `void`

Defined in: packages/realtime-openai-live/src/live-transport.ts:239

Observes metadata changes, including autoplay recovery and finalization.

#### Parameters

##### handler

() => `void`

#### Returns

() => `void`
