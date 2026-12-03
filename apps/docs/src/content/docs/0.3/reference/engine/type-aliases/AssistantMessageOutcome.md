---
editUrl: false
next: false
prev: false
title: "AssistantMessageOutcome"
---

> **AssistantMessageOutcome** = \{ `ok`: `true`; `outcome`: `"inserted"` \| `"deduped"`; \} \| \{ `code`: `"ValidationError"` \| `"session_capacity"` \| `"session_mismatch"` \| `"connection_closed"`; `error`: `string`; `ok`: `false`; \}

Defined in: packages/engine/src/lib/agent-session/connection.ts:157

The answer to [AgentConnection.addAssistantMessage](/reference/engine/interfaces/agentconnection/#addassistantmessage).

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Union Members

### Type Literal

\{ `ok`: `true`; `outcome`: `"inserted"` \| `"deduped"`; \}

#### ok

> `readonly` **ok**: `true`

#### outcome

> `readonly` **outcome**: `"inserted"` \| `"deduped"`

`inserted` for a new message id, `deduped` for a repeated one.

***

### Type Literal

\{ `code`: `"ValidationError"` \| `"session_capacity"` \| `"session_mismatch"` \| `"connection_closed"`; `error`: `string`; `ok`: `false`; \}

#### code

> `readonly` **code**: `"ValidationError"` \| `"session_capacity"` \| `"session_mismatch"` \| `"connection_closed"`

`ValidationError` for a malformed message or over-size content,
`session_capacity` once too many message ids were remembered,
`session_mismatch` for a message of another session, and
`connection_closed` after `close()`.

#### error

> `readonly` **error**: `string`

User-safe description of the refusal.

#### ok

> `readonly` **ok**: `false`
