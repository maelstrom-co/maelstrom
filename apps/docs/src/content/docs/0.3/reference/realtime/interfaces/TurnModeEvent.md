---
editUrl: false
next: false
prev: false
title: "TurnModeEvent"
---

Defined in: packages/realtime/src/lib/realtime-session/provider-adapter.types.ts:64

Reports the usable turn mode for the current adapter connection. `error` is
present only when attempted automatic control degraded to manual mode; a
clean event clears any diagnostic retained from an earlier mode.

## Properties

### error?

> `readonly` `optional` **error?**: `unknown`

Defined in: packages/realtime/src/lib/realtime-session/provider-adapter.types.ts:75

Automatic-mode degradation cause; omitted for a clean mode transition.

***

### mode

> `readonly` **mode**: [`TurnMode`](/reference/realtime/type-aliases/turnmode/)

Defined in: packages/realtime/src/lib/realtime-session/provider-adapter.types.ts:73

Mode ready for consumers when this event is delivered. Before emitting
`manual`, an adapter must expose its current [AdapterTurnControl](/reference/realtime/interfaces/adapterturncontrol/).
An adapter whose control offers `setTurnMode` also exposes it before
emitting `automatic`.

***

### type

> `readonly` **type**: `"turn_mode"`

Defined in: packages/realtime/src/lib/realtime-session/provider-adapter.types.ts:66

Event discriminator.
