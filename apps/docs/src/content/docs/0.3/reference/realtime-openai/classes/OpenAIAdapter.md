---
editUrl: false
next: false
prev: false
title: "OpenAIAdapter"
---

Defined in: packages/realtime-openai/src/openai-adapter.ts:203

A RealtimeProviderAdapter that connects the browser directly to
OpenAI `gpt-realtime` over WebRTC: mints an ephemeral client secret via the
injected `mintToken`, exchanges SDP with `POST /v1/realtime/calls`, and
drives tool calls / grounding pushes over the `oai-events` data channel.

The data-channel envelope → adapter-event mapping lives in
parseOpenAIServerEvent; this class owns the provider-specific WebRTC,
response lifecycle, and transcript-confirmed interruption bookkeeping around
that mapping. The browser's WebRTC implementation itself is not unit-tested.

## Example

```ts
const adapter = new OpenAIAdapter({
  mintToken: () => fetch('/api/realtime/mint', { method: 'POST', ... }).then(r => r.json()),
});
const session = new RealtimeSession({ adapter, instance, sessionId });
await session.connect();
```

## Implements

- `RealtimeProviderAdapter`
- `RealtimeGreetingAdapter`

## Constructors

### Constructor

> **new OpenAIAdapter**(`options`): `OpenAIAdapter`

Defined in: packages/realtime-openai/src/openai-adapter.ts:299

#### Parameters

##### options

[`OpenAIAdapterOptions`](/reference/realtime-openai/interfaces/openaiadapteroptions/)

#### Returns

`OpenAIAdapter`

## Properties

### inputControl

> `readonly` **inputControl**: `AdapterInputControl`

Defined in: packages/realtime-openai/src/openai-adapter.ts:253

Microphone input gate that mutes user capture on the active connection
without disconnecting or cancelling in-flight tool work.

#### Implementation of

`RealtimeProviderAdapter.inputControl`

***

### observations

> `readonly` **observations**: `AdapterVoiceObservations`

Defined in: packages/realtime-openai/src/openai-adapter.ts:238

Transcript fragments on a local receipt-time timeline, one per provider
conversation item. The item's final event revises its fragment with the
full text. The fixed greeting appears as one final assistant fragment when
its playback starts. While local playback barge-in runs, its microphone
detector reports media `userSpeech`: active on onset, inactive on end, and
unknown then inactive on a misfire. User speech returns to unknown when the
detector becomes unavailable or the connection ends. Other media evidence
is not reported.

#### Implementation of

`RealtimeProviderAdapter.observations`

***

### playbackControl

> `readonly` **playbackControl**: `AdapterPlaybackControl`

Defined in: packages/realtime-openai/src/openai-adapter.ts:264

Provider-neutral playback-recovery capability backed by the remote audio
element. Reports blocked state on autoplay refusal and retries playback
without reconnecting.

#### Implementation of

`RealtimeProviderAdapter.playbackControl`

## Methods

### activateAudio()

> **activateAudio**(): `void`

Defined in: packages/realtime-openai/src/openai-adapter.ts:646

Unlocks retained Web Audio activation in the initiating gesture.

#### Returns

`void`

#### Implementation of

`RealtimeGreetingAdapter.activateAudio`

***

### connect()

> **connect**(`opts`): `Promise`\<`void`\>

Defined in: packages/realtime-openai/src/openai-adapter.ts:382

Mints a token, captures the microphone, and opens the browser-to-OpenAI
WebRTC session. Capture requests AEC, noise suppression, and automatic gain
control as best-effort browser preferences; it does not promise that a
browser, device, or audio route applies them. After acquisition is confirmed
as current, enabled debug logging projects only applied booleans (or
`unavailable`) from the original track before attachment. Superseded
acquisitions are stopped without attachment or diagnostics, and missing or
throwing settings APIs do not fail connection.

Duplicate connections are rejected. Token, microphone, and SDP failures
reject after this attempt's resources are released. Unlike LiveKit, OpenAI
owns turn detection and has no local VAD clone or publication gate.

#### Parameters

##### opts

`AdapterConnectOptions`

#### Returns

`Promise`\<`void`\>

#### Implementation of

`RealtimeProviderAdapter.connect`

***

### disconnect()

> **disconnect**(): `Promise`\<`void`\>

Defined in: packages/realtime-openai/src/openai-adapter.ts:566

#### Returns

`Promise`\<`void`\>

#### Implementation of

`RealtimeProviderAdapter.disconnect`

***

### getAudioPlaybackStatus()

> **getAudioPlaybackStatus**(): [`OpenAIAudioPlaybackStatus`](/reference/realtime-openai/type-aliases/openaiaudioplaybackstatus/)

Defined in: packages/realtime-openai/src/openai-adapter.ts:654

Last observed remote media-element attempt for the current stream.
Browser acceptance does not establish audible or continuous playback.

#### Returns

[`OpenAIAudioPlaybackStatus`](/reference/realtime-openai/type-aliases/openaiaudioplaybackstatus/)

***

### getAudioStreams()

> **getAudioStreams**(): `AdapterAudioStreams`

Defined in: packages/realtime-openai/src/openai-adapter.ts:570

Streams for UI metering. Never throws; absent streams are undefined.

#### Returns

`AdapterAudioStreams`

#### Implementation of

`RealtimeProviderAdapter.getAudioStreams`

***

### injectGrounding()

> **injectGrounding**(`text`): `void`

Defined in: packages/realtime-openai/src/openai-adapter.ts:602

Pushes a terse grounding string into the model's context. The adapter
owns whatever latest-wins mechanics apply at the wire/session level
(e.g. overwriting session instructions rather than queuing utterances);
`RealtimeSession` additionally debounces calls into this method so the
adapter is never asked to collapse a rapid burst on its own.

#### Parameters

##### text

`string`

#### Returns

`void`

#### Implementation of

`RealtimeProviderAdapter.injectGrounding`

***

### on()

> **on**(`handler`): `Unsubscribe`

Defined in: packages/realtime-openai/src/openai-adapter.ts:638

#### Parameters

##### handler

(`event`) => `void`

#### Returns

`Unsubscribe`

#### Implementation of

`RealtimeProviderAdapter.on`

***

### resumeAudioPlayback()

> **resumeAudioPlayback**(): `Promise`\<`void`\>

Defined in: packages/realtime-openai/src/openai-adapter.ts:674

Retries the existing remote audio element within the caller's user gesture.
Does not mint a grant, reconnect, acquire a microphone, or replay speech.
A current failure rejects with its original reason as `cause`; retired
attempts settle without changing current state. No attached stream is a no-op.
Acceptance is not proof of audibility.

#### Returns

`Promise`\<`void`\>

***

### sendToolResult()

> **sendToolResult**(`callId`, `output`): `Promise`\<`void`\>

Defined in: packages/realtime-openai/src/openai-adapter.ts:574

Sends a tool call's result back to the model.

#### Parameters

##### callId

`ToolCallId`

##### output

`ToolResult`

#### Returns

`Promise`\<`void`\>

#### Implementation of

`RealtimeProviderAdapter.sendToolResult`

***

### speakAssistantText()

> **speakAssistantText**(`args`): `Promise`\<`GreetingSpeechResult`\>

Defined in: packages/realtime-openai/src/openai-adapter.ts:682

Delegates provider handoff and local presentation to its package-private owner.

#### Parameters

##### args

###### id

`MessageId`

###### onPlaybackStart?

() => `void`

###### signal

`AbortSignal`

###### text

`string`

#### Returns

`Promise`\<`GreetingSpeechResult`\>

#### Implementation of

`RealtimeGreetingAdapter.speakAssistantText`

***

### subscribeAudioPlayback()

> **subscribeAudioPlayback**(`handler`): `Unsubscribe`

Defined in: packages/realtime-openai/src/openai-adapter.ts:663

Observes subsequent remote playback-attempt state changes. Read the current
value with [OpenAIAdapter.getAudioPlaybackStatus](/reference/realtime-openai/classes/openaiadapter/#getaudioplaybackstatus); subscription does not emit immediately.
Observer failures do not affect playback or connection cleanup.

#### Parameters

##### handler

() => `void`

#### Returns

`Unsubscribe`
