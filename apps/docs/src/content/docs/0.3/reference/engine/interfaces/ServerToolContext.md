---
editUrl: false
next: false
prev: false
title: "ServerToolContext"
---

Defined in: packages/engine/src/lib/agent-session/server-tool.ts:42

Per-call context handed to a Server Tool. Identity reaches tools only through this object.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Properties

### signal

> `readonly` **signal**: `AbortSignal`

Defined in: packages/engine/src/lib/agent-session/server-tool.ts:48

Aborts when the run is cancelled or out of budget.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### token?

> `readonly` `optional` **token?**: `string`

Defined in: packages/engine/src/lib/agent-session/server-tool.ts:46

The credential the host forwarded with the connection, when there is one.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### user

> `readonly` **user**: `unknown`

Defined in: packages/engine/src/lib/agent-session/server-tool.ts:44

The user supplied when the connection opened.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::
