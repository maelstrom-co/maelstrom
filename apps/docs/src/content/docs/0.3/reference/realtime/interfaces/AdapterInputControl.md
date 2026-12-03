---
editUrl: false
next: false
prev: false
title: "AdapterInputControl"
---

Defined in: packages/realtime/src/lib/realtime-session/provider-adapter.types.ts:170

Optional microphone input gate owned by an adapter. `setInputEnabled(false)`
stops capturing user speech without disconnecting the session, cancelling
in-flight tool work, or altering playback. `setInputEnabled(true)` restores
capture on the same connection. The gate is independent of
[AdapterTurnControl](/reference/realtime/interfaces/adapterturncontrol/): a turn started while input is disabled stays
silent until input is enabled again.

## Methods

### setInputEnabled()

> **setInputEnabled**(`enabled`): `void` \| `Promise`\<`void`\>

Defined in: packages/realtime/src/lib/realtime-session/provider-adapter.types.ts:175

Enables or disables microphone input on the current connection. Calls while
disconnected or matching the current state may be no-ops.

#### Parameters

##### enabled

`boolean`

#### Returns

`void` \| `Promise`\<`void`\>
