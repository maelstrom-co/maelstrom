---
editUrl: false
next: false
prev: false
title: "UseVoiceResult"
---

Defined in: packages/react-realtime/src/lib/maelstrom-realtime.ts:270

Return value of the `useVoice()` hook added by [maelstromRealtime](/reference/react-realtime/functions/maelstromrealtime/).

The hook reports what the session is doing; it does not promise a fixed
sequence of events. There is no universal state progression across providers
and no universal retry policy, because each adapter owns its own connection
and turn behavior. Render the current `state` rather than inferring success
from an expected order, and use the typed error together with your own
deployment policy to decide whether to request microphone permission, repair
token minting, inspect the connection, or offer a reconnect.

## Type Parameters

### Provider

`Provider` = `undefined`

## Properties

### assistantTranscript

> `readonly` **assistantTranscript**: `TranscriptEntry` \| `undefined`

Defined in: packages/react-realtime/src/lib/maelstrom-realtime.ts:292

Latest accumulated or final assistant transcript; reset when the session is replaced.

***

### connect

> `readonly` **connect**: () => `Promise`\<`void`\>

Defined in: packages/react-realtime/src/lib/maelstrom-realtime.ts:343

Connects the shared session; concurrent lifecycle safety is session-owned.

Resolving means the provider session is ready. Rejecting means the attempt
failed; the session usually moves to `error` with the cause in `lastError`,
but an attempt invalidated by a concurrent `disconnect()` rejects while the
session stays `idle`, so read `state` rather than inferring it from the
rejection. Calling this while a connection is already starting or live may
be a no-op, and it resolves without connecting while a provider switch runs.

#### Returns

`Promise`\<`void`\>

***

### disconnect

> `readonly` **disconnect**: () => `Promise`\<`void`\>

Defined in: packages/react-realtime/src/lib/maelstrom-realtime.ts:350

Disconnects the shared session regardless of other mounted consumers.

Calling this while no session is live may be a no-op. A rejection is not
swallowed, so cleanup failures stay visible and can be retried.

#### Returns

`Promise`\<`void`\>

***

### error

> `readonly` **error**: `unknown`

Defined in: packages/react-realtime/src/lib/maelstrom-realtime.ts:288

Failure behind the current `error` state, if any.

***

### greetingState

> `readonly` **greetingState**: `GreetingState`

Defined in: packages/react-realtime/src/lib/maelstrom-realtime.ts:286

Retained fixed-greeting presentation lifecycle from the shared
RealtimeSession, initialized synchronously from coordinator proof
and updated for every `useVoice()` consumer. It is not a hook-local timer,
caption, error, `VoiceSessionState`, or turn-mode derivation.

`pending` is retryable; `preparing` starts before the provider handshake and
can wait indefinitely for Engine readiness; `settled` ends presentation
without implying provider activity or speech success; `skipped` is the
terminal explicit user choice; and `not_configured` means that no greeting
exists. Retained terminal proof survives shared session recreation, and
stale connection generations cannot update it.

***

### inputMuted

> `readonly` **inputMuted**: `boolean`

Defined in: packages/react-realtime/src/lib/maelstrom-realtime.ts:357

Whether microphone input is currently muted on the active session.

***

### playbackBlocked

> `readonly` **playbackBlocked**: `boolean`

Defined in: packages/react-realtime/src/lib/maelstrom-realtime.ts:370

Whether the active adapter reports that browser autoplay policy has blocked
remote audio playback. Always `false` while disconnected or when the
adapter does not support playback-blocked reporting.

***

### provider

> `readonly` **provider**: `Provider`

Defined in: packages/react-realtime/src/lib/maelstrom-realtime.ts:299

Provider of the current session.

***

### resumePlayback

> `readonly` **resumePlayback**: () => `Promise`\<`void`\>

Defined in: packages/react-realtime/src/lib/maelstrom-realtime.ts:375

Retries blocked audio playback on the shared session within a user gesture.
Resolves as a no-op when disconnected or unsupported.

#### Returns

`Promise`\<`void`\>

***

### session

> `readonly` **session**: `RealtimeSession`

Defined in: packages/react-realtime/src/lib/maelstrom-realtime.ts:297

Advanced access to the shared realtime session and its audio streams. A
provider switch replaces it, and every consumer re-renders with the new one.

***

### setInputMuted

> `readonly` **setInputMuted**: (`muted`) => `void`

Defined in: packages/react-realtime/src/lib/maelstrom-realtime.ts:364

Mutes or unmutes microphone input on the shared session without
disconnecting voice or cancelling in-flight intent work. Resets on
disconnect. A mute request is ignored, and `inputMuted` stays `false`,
when the provider adapter cannot gate its microphone.

#### Parameters

##### muted

`boolean`

#### Returns

`void`

***

### skipGreeting

> `readonly` **skipGreeting**: () => `void`

Defined in: packages/react-realtime/src/lib/maelstrom-realtime.ts:355

Synchronously skip the shared configured greeting. This is idempotent,
shared by every hook consumer, and never disconnects voice.

#### Returns

`void`

***

### state

> `readonly` **state**: `VoiceSessionState`

Defined in: packages/react-realtime/src/lib/maelstrom-realtime.ts:272

Lifecycle state of the shared session, updated for every consumer.

***

### switching

> `readonly` **switching**: `boolean`

Defined in: packages/react-realtime/src/lib/maelstrom-realtime.ts:301

True from the start of a provider switch until it commits, fails, or is superseded.

***

### switchProvider

> `readonly` **switchProvider**: (`provider`) => `Promise`\<`void`\>

Defined in: packages/react-realtime/src/lib/maelstrom-realtime.ts:317

Switches every consumer to a new session for `provider`. The current
session disconnects first, then the extension builds the new adapter and
session with the same recovery memory and greeting coordinator, so the
one-introduction rule holds across providers. Transcripts reset.

Resolves once the request settles; read `provider` for the outcome. The
current provider resolves at once, a second call for the pending target
shares its promise, and a call for another target supersedes it, so the
earlier request resolves without building. Rejects when the old session
fails to disconnect or the new one fails to build, leaving the current
session in place, disconnected. Rejects with a `RangeError` for a
provider missing from [MaelstromRealtimeBaseOptions.providers](/reference/react-realtime/interfaces/maelstromrealtimebaseoptions/#providers).
With no mounted consumer, the choice is remembered for the next session.

#### Parameters

##### provider

`Provider`

#### Returns

`Promise`\<`void`\>

***

### turnControl?

> `readonly` `optional` **turnControl?**: `AdapterTurnControl`

Defined in: packages/react-realtime/src/lib/maelstrom-realtime.ts:325

Adapter-owned turn controls, available after the session establishes
manual mode, or in either mode when the adapter can switch modes on this
connection (`setTurnMode` is then present). Read `turnMode` for the active
mode. Lifecycle teardown removes the controls, even while the last mode
and its diagnostic remain retained.

***

### turnMode

> `readonly` **turnMode**: `"manual"` \| `"automatic"`

Defined in: packages/react-realtime/src/lib/maelstrom-realtime.ts:327

Current provider-neutral turn-boundary mode retained by the session.

***

### turnModeError

> `readonly` **turnModeError**: `unknown`

Defined in: packages/react-realtime/src/lib/maelstrom-realtime.ts:332

Diagnostic from automatic-mode degradation. Clean automatic or intentional
manual transitions clear it. It must not be rendered verbatim or serialized.

***

### userTranscript

> `readonly` **userTranscript**: `TranscriptEntry` \| `undefined`

Defined in: packages/react-realtime/src/lib/maelstrom-realtime.ts:290

Latest accumulated or final user transcript; reset when the session is replaced.
