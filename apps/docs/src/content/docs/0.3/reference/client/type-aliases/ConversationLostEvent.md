---
editUrl: false
next: false
prev: false
title: "ConversationLostEvent"
---

> **ConversationLostEvent** = [`ConversationEndedEvent`](/reference/client/type-aliases/conversationendedevent/) \| [`StaleRunLostEvent`](/reference/client/type-aliases/stalerunlostevent/) \| [`StaleInputLostEvent`](/reference/client/type-aliases/staleinputlostevent/)

Defined in: packages/client/src/lib/orchestrator/conversation-event.types.ts:90

Emitted when the Agent Session conversation is lost, discriminated by
`reason`.

After `disconnected` or `connector_replaced` no further events arrive from
that session. After `stale_run` the run is presumed lost but late events
for it may still arrive and are delivered. The stale loss starts a new
session, so a `ui_applied` acknowledgement for a change still being applied
is dropped.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::
