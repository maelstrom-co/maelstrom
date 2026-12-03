---
editUrl: false
next: false
prev: false
title: "AdapterPlaybackControl"
---

Defined in: packages/realtime/src/lib/realtime-session/provider-adapter.types.ts:415

Optional playback-recovery capability for adapters whose browser audio
output can be blocked by autoplay policy. Adapters that do not expose
browser playback blocking omit this field.

## Methods

### isBlocked()

> **isBlocked**(): `boolean`

Defined in: packages/realtime/src/lib/realtime-session/provider-adapter.types.ts:420

Whether the adapter's current remote audio playback is blocked by browser
autoplay policy and waiting for a user gesture to resume.

#### Returns

`boolean`

***

### resume()

> **resume**(): `Promise`\<`void`\>

Defined in: packages/realtime/src/lib/realtime-session/provider-adapter.types.ts:430

Retries blocked audio playback within the caller's user gesture.
Resolution proves browser play acceptance, not audibility.

#### Returns

`Promise`\<`void`\>

***

### subscribe()

> **subscribe**(`handler`): `Unsubscribe`

Defined in: packages/realtime/src/lib/realtime-session/provider-adapter.types.ts:425

Subscribes to playback-blocked state changes. The returned disposer
releases the subscription.

#### Parameters

##### handler

() => `void`

#### Returns

`Unsubscribe`
