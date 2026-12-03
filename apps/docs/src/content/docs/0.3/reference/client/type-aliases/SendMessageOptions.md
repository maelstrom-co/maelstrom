---
editUrl: false
next: false
prev: false
title: "SendMessageOptions"
---

> **SendMessageOptions** = `object`

Defined in: packages/client/src/lib/orchestrator/conversation-event.types.ts:182

Options for `orchestrator.sendMessage`.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Properties

### source?

> `optional` **source?**: `AgentInputSource`

Defined in: packages/client/src/lib/orchestrator/conversation-event.types.ts:184

How the user produced the message. Defaults to `'text'`.
