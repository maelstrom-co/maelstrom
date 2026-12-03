---
editUrl: false
next: false
prev: false
title: "AgentConnection"
---

Defined in: packages/engine/src/lib/agent-session/connection.ts:110

One connection's ordered Agent Session event stream.

Capacity is bounded per connection:
- At most 32 utterances are pending, including the one being planned or
  awaiting acknowledgement. A further utterance receives an `error` event
  with code `queue_full` and is not remembered, so it can be sent again.
- At most 4,096 input IDs are remembered, with no eviction, so a repeated
  input is always ignored. After that, a new utterance receives an `error`
  event with code `session_capacity`. The host must open a new connection
  to continue.
- At most 4,096 injected assistant message IDs are remembered, with no
  eviction, so a repeated message always answers `deduped`. After that,
  [AgentConnection.addAssistantMessage](/reference/engine/interfaces/agentconnection/#addassistantmessage) refuses a new message ID with
  code `session_capacity`.
- Each UI change waits for acknowledgement for at most
  [OpenConnectionOptions.acknowledgementTimeoutMs](/reference/engine/interfaces/openconnectionoptions/#acknowledgementtimeoutms), 30 seconds by
  default. On the UI-only route a timeout fails only that run and the
  next queued utterance is planned. On an agent connection a timeout of a
  `change_screen` change answers the goals that depend on it `unknown`,
  leaves a goal with a clarification verdict at `needs_clarification`, and
  lets the next queued Screen Change start.
- Each Planner call for a UI change may run for at most 30 seconds. On the
  UI-only route the run then fails with code `planning_timeout`.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Methods

### addAssistantMessage()

> **addAssistantMessage**(`message`): `Promise`\<[`AssistantMessageOutcome`](/reference/engine/type-aliases/assistantmessageoutcome/)\>

Defined in: packages/engine/src/lib/agent-session/connection.ts:145

Adds a developer-written assistant message to the conversation. It
appears in [getHistory](/reference/engine/interfaces/agentconnection/#gethistory) and, as assistant content, in the prompt of
the next Agent Run. A repeated message id answers `deduped` and adds
nothing. After `close()` it answers `connection_closed`. A message that
fails AssistantInjectionMessageSchema, or whose content is longer
than the transcript bound, answers `ValidationError`, and a message for
another session answers `session_mismatch`. At most 4,096 message ids
are remembered, with no eviction, so once they are used up a new id
answers `session_capacity` while a remembered id still answers
`deduped`. A refused message adds nothing.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

#### Parameters

##### message

`AssistantInjectionMessage`

#### Returns

`Promise`\<[`AssistantMessageOutcome`](/reference/engine/type-aliases/assistantmessageoutcome/)\>

***

### close()

> **close**(): `void`

Defined in: packages/engine/src/lib/agent-session/connection.ts:149

Aborts pending work and releases listeners. Idempotent; no later events are emitted.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

#### Returns

`void`

***

### getHistory()

> **getHistory**(): `Promise`\<readonly `SessionHistoryEntry`[]\>

Defined in: packages/engine/src/lib/agent-session/connection.ts:132

Reads the conversation of this connection, oldest first: one `turn` per
utterance that started on either route and one `injection` per injected
assistant message, within the transcript bound. Empty until an utterance
starts or an assistant message is added, and after `close()`. Never
carries tool payloads, identity or Instance content. Every recording
that changes an entry also sends that entry, as it now stands, as a
`history` event: the user input when a run starts, each reply delta,
a closing message, a UI change line and an injected message.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

#### Returns

`Promise`\<readonly `SessionHistoryEntry`[]\>

***

### send()

> **send**(`input`): `Promise`\<`void`\>

Defined in: packages/engine/src/lib/agent-session/connection.ts:119

Accepts untrusted input. An utterance resolves when its run finishes, on
either route. A UI change keeps it pending until `ui_applied` or the
acknowledgement timeout, and a UI-only run with no change finishes once
its plan settled. Sends queued behind earlier work can also remain
pending. Input sent after `close()` is dropped without an event or
a diagnostic.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

#### Parameters

##### input

`unknown`

#### Returns

`Promise`\<`void`\>

***

### subscribe()

> **subscribe**(`listener`): () => `void`

Defined in: packages/engine/src/lib/agent-session/connection.ts:121

Observes future events in emission order. Returns an unsubscribe function; there is no replay.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

#### Parameters

##### listener

(`event`) => `void`

#### Returns

() => `void`
