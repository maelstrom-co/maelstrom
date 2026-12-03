---
editUrl: false
next: false
prev: false
title: "SessionHistoryEntry"
---

> **SessionHistoryEntry** = \{ `assistantMessage?`: `string`; `id`: [`MessageId`](/reference/protocol/type-aliases/messageid/); `kind`: `"turn"`; `sessionId`: [`SessionId`](/reference/protocol/type-aliases/sessionid/); `timestamp`: `number`; `uiChange?`: `string`; `userIntent`: `string`; \} \| \{ `content`: `string`; `id`: [`MessageId`](/reference/protocol/type-aliases/messageid/); `kind`: `"injection"`; `sessionId`: [`SessionId`](/reference/protocol/type-aliases/sessionid/); `timestamp`: `number`; \}

Defined in: packages/protocol/src/lib/session-history-entry.ts:43

Wire-format projection of a single history entry, returned by
`Engine.getHistory` and by an Agent Session connection's `getHistory`, and
surfaced to clients through the connector and orchestrator layers.

Intentionally smaller than what the engine records: an Agent Session keeps
tool calls, tool results and run endings in its transcript, and the legacy
history store keeps full chart requests and responses. Clients resuming a
conversation only need enough to render the chat (the user's intent, the
assistant's reply and a line about any UI change), so the wire DTO carries
those directly and lets the engine evolve its internal record without
breaking the contract.

`kind` discriminates a conversation turn (`turn`) from a developer-supplied
assistant message (`injection`).

 - `turn`: `userIntent` is the user-facing text of the turn. May be `''`
   when the turn carried no user intent (e.g. a layout-only update from a
   resize). Empty is a legal value with semantic meaning ("no user input on
   this turn"). `assistantMessage` is the assistant's reply, absent when
   the turn shipped without one. `uiChange` is a line about the UI changes
   the turn sent and their outcomes, absent until one settles.
 - `injection`: `content` is the injected assistant text verbatim.

The exact derivation of `userIntent` is the engine's choice. Clients SHOULD
treat the field as opaque text suitable for direct rendering.

`id` is the MessageId of the input that started the turn, or of the
injected message, so callers can dedupe against locally-known requests.
A turn and an injection can carry the same `id`, so `kind` and `id`
together identify an entry.
`timestamp` is wall-clock milliseconds (guaranteed finite by the wire
schema).

## Union Members

### Type Literal

\{ `assistantMessage?`: `string`; `id`: [`MessageId`](/reference/protocol/type-aliases/messageid/); `kind`: `"turn"`; `sessionId`: [`SessionId`](/reference/protocol/type-aliases/sessionid/); `timestamp`: `number`; `uiChange?`: `string`; `userIntent`: `string`; \}

#### assistantMessage?

> `readonly` `optional` **assistantMessage?**: `string`

#### id

> `readonly` **id**: [`MessageId`](/reference/protocol/type-aliases/messageid/)

#### kind

> `readonly` **kind**: `"turn"`

#### sessionId

> `readonly` **sessionId**: [`SessionId`](/reference/protocol/type-aliases/sessionid/)

#### timestamp

> `readonly` **timestamp**: `number`

#### uiChange?

> `readonly` `optional` **uiChange?**: `string`

One line about the UI changes this turn sent to the browser, written
by the Engine as `<outcome>: "<goal>"`, such as
`applied: "show order o-1"`. The goal is quoted as given: the user's
utterance on the UI-only route, or the goal the agent passed to
`change_screen`, which can carry exact values such as an order id.
Set for every change that went out whatever its outcome, so it also
reports a change that `failed` or whose outcome is `unknown`. Several
changes are joined by `; `. Absent when no change went out for the
turn, while a change still awaits its outcome, and on turns from the
request/reply history.

#### userIntent

> `readonly` **userIntent**: `string`

***

### Type Literal

\{ `content`: `string`; `id`: [`MessageId`](/reference/protocol/type-aliases/messageid/); `kind`: `"injection"`; `sessionId`: [`SessionId`](/reference/protocol/type-aliases/sessionid/); `timestamp`: `number`; \}
