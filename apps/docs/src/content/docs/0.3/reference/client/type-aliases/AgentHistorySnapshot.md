---
editUrl: false
next: false
prev: false
title: "AgentHistorySnapshot"
---

> **AgentHistorySnapshot** = `object`

Defined in: packages/client/src/lib/orchestrator/agent-history-tracker.ts:22

The conversation of the Orchestrator's session as the Engine projects it,
kept live by the history updates the Engine pushes.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Properties

### entries

> `readonly` **entries**: readonly `SessionHistoryEntry`[]

Defined in: packages/client/src/lib/orchestrator/agent-history-tracker.ts:30

History entries, oldest first, in the shape `Orchestrator.getHistory`
returns. A turn whose Agent Run is still going shows what it recorded so
far and grows as the run streams.

***

### error

> `readonly` **error**: `Error` \| `null`

Defined in: packages/client/src/lib/orchestrator/agent-history-tracker.ts:32

Why the newest read failed. Null unless `status` is `error`.

***

### status

> `readonly` **status**: [`AgentHistoryStatus`](/reference/client/type-aliases/agenthistorystatus/)

Defined in: packages/client/src/lib/orchestrator/agent-history-tracker.ts:24

Whether the history was read, is being read or failed to read.
