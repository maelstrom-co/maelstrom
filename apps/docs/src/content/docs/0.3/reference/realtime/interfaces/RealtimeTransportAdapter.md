---
editUrl: false
next: false
prev: false
title: "RealtimeTransportAdapter"
---

Defined in: packages/realtime/src/lib/realtime-session/provider-adapter.types.ts:231

Provider-neutral transport lifecycle and observations, independently usable
before a provider has a Maelstrom tool integration. Options belong to the
implemented transport. RealtimeSession requires RealtimeProviderAdapter.

## Extended by

- [`RealtimeProviderAdapter`](/reference/realtime/interfaces/realtimeprovideradapter/)

## Type Parameters

### Options

`Options` = [`AdapterConnectOptions`](/reference/realtime/interfaces/adapterconnectoptions/)

## Properties

### diagnostics?

> `readonly` `optional` **diagnostics?**: [`AdapterDiagnosticSource`](/reference/realtime/interfaces/adapterdiagnosticsource/)

Defined in: packages/realtime/src/lib/realtime-session/provider-adapter.types.ts:233

Optional projected provider evidence. Subscription enables diagnostics without starting transport work.

***

### observations?

> `readonly` `optional` **observations?**: [`AdapterVoiceObservations`](/reference/realtime/interfaces/adaptervoiceobservations/)

Defined in: packages/realtime/src/lib/realtime-session/provider-adapter.types.ts:235

Optional continuous media and transcript evidence.

***

### playbackControl?

> `readonly` `optional` **playbackControl?**: [`AdapterPlaybackControl`](/reference/realtime/interfaces/adapterplaybackcontrol/)

Defined in: packages/realtime/src/lib/realtime-session/provider-adapter.types.ts:237

Optional playback-recovery capability when browser autoplay can block output.

## Methods

### connect()

> **connect**(`opts`): `Promise`\<`void`\>

Defined in: packages/realtime/src/lib/realtime-session/provider-adapter.types.ts:239

Starts one explicit connection attempt from a user action.

#### Parameters

##### opts

`Options`

#### Returns

`Promise`\<`void`\>

***

### disconnect()

> **disconnect**(): `Promise`\<`void`\>

Defined in: packages/realtime/src/lib/realtime-session/provider-adapter.types.ts:241

Releases local participation and bounds provider finalization.

#### Returns

`Promise`\<`void`\>

***

### getAudioStreams()

> **getAudioStreams**(): [`AdapterAudioStreams`](/reference/realtime/interfaces/adapteraudiostreams/)

Defined in: packages/realtime/src/lib/realtime-session/provider-adapter.types.ts:243

Current media streams for metering.

#### Returns

[`AdapterAudioStreams`](/reference/realtime/interfaces/adapteraudiostreams/)

***

### on()

> **on**(`handler`): `Unsubscribe`

Defined in: packages/realtime/src/lib/realtime-session/provider-adapter.types.ts:245

Subscribes to lifecycle events.

#### Parameters

##### handler

(`event`) => `void`

#### Returns

`Unsubscribe`
