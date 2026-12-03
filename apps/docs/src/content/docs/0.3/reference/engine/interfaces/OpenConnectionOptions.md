---
editUrl: false
next: false
prev: false
title: "OpenConnectionOptions"
---

Defined in: packages/engine/src/lib/agent-session/connection.ts:46

Server-owned context and clock for one connection. Never supplied to the Planner.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Properties

### acknowledgementTimeoutMs?

> `readonly` `optional` **acknowledgementTimeoutMs?**: `number`

Defined in: packages/engine/src/lib/agent-session/connection.ts:80

Maximum wait in milliseconds for the browser to acknowledge a UI change
with `ui_applied`. Defaults to 30,000. Must be a positive integer no
greater than 2,147,483,647, or opening the connection throws. On the
UI-only route, when it elapses, the queue sends an `error` event for the
change, only that run finishes with code `ui_ack_timeout`, and the next
queued utterance is planned. A `change_screen` change of
an Agent Run waits as long, then its goals that depend on the change
answer `unknown`, a goal with a clarification verdict keeps
`needs_clarification`, and the next queued Screen Change starts on the
last acknowledged Chart.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### capabilities?

> `readonly` `optional` **capabilities?**: `unknown`

Defined in: packages/engine/src/lib/agent-session/connection.ts:54

Browser capability manifest, opaque until Client Tools are configured.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### clock?

> `readonly` `optional` **clock?**: () => `number`

Defined in: packages/engine/src/lib/agent-session/connection.ts:56

Monotonic millisecond clock for measuring run duration. Defaults to performance.now.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

#### Returns

`number`

***

### scheduleTimeout?

> `readonly` `optional` **scheduleTimeout?**: (`callback`, `ms`) => () => `void`

Defined in: packages/engine/src/lib/agent-session/connection.ts:67

Schedules a callback after a delay in milliseconds and returns a function
that cancels it. On both routes the Screen Change queue uses it for the
planning timeout and the acknowledgement timeout, and the connection
uses it to pace `history` events of a streamed reply. Agent connections
also use it for Agent Run deadlines and the batch fill timeout. Defaults to
`globalThis.setTimeout`, cancelled with `globalThis.clearTimeout`.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

Calls `callback` once after `ms` milliseconds and returns a function
that cancels the call when it has not happened yet.

#### Parameters

##### callback

() => `void`

##### ms

`number`

#### Returns

() => `void`

***

### sessionId

> `readonly` **sessionId**: `SessionId`

Defined in: packages/engine/src/lib/agent-session/connection.ts:48

Session the host authorized before opening this connection.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### token?

> `readonly` `optional` **token?**: `string`

Defined in: packages/engine/src/lib/agent-session/connection.ts:52

Optional application credential. Provider API keys do not belong here.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### user

> `readonly` **user**: `unknown`

Defined in: packages/engine/src/lib/agent-session/connection.ts:50

Host-authenticated principal, opaque to the UI-only route. Use null for anonymous applications.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### wallClock?

> `readonly` `optional` **wallClock?**: () => `number`

Defined in: packages/engine/src/lib/agent-session/connection.ts:58

Wall-clock milliseconds stamped on history turns. Defaults to `Date.now`.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

#### Returns

`number`
