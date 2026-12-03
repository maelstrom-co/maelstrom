---
editUrl: false
next: false
prev: false
title: "AgentHistoryEvent"
---

Defined in: packages/protocol/src/lib/agent-wire.ts:662

The current projection of one session history entry, sent whenever the
conversation records something that entry shows: the user input that
starts a run, streamed reply text, a closing message, a UI change line or
an injected assistant message. A run that is still going sends its turn
as it stands, so the turn grows with each event. The entry replaces any
earlier entry with the same `kind` and `id`. A turn and an injected message
can carry the same `id` and are distinct entries.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Properties

### entry

> **entry**: [`SessionHistoryEntry`](/reference/protocol/type-aliases/sessionhistoryentry/)

Defined in: packages/protocol/src/lib/agent-wire.ts:668

The entry as the Engine projects it now.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### type

> **type**: `"history"`

Defined in: packages/protocol/src/lib/agent-wire.ts:664

Member discriminator.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### version

> **version**: `1`

Defined in: packages/protocol/src/lib/agent-wire.ts:666

Agent wire version, always [AGENT\_WIRE\_VERSION](/reference/protocol/variables/agent_wire_version/).

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::
