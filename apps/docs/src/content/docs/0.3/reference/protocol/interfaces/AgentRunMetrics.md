---
editUrl: false
next: false
prev: false
title: "AgentRunMetrics"
---

Defined in: packages/protocol/src/lib/agent-wire.ts:150

Counters describing the cost of one Agent Run.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Properties

### elapsedMs

> **elapsedMs**: `number`

Defined in: packages/protocol/src/lib/agent-wire.ts:156

Wall-clock duration of the run in milliseconds.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### inputTokens

> **inputTokens**: `number`

Defined in: packages/protocol/src/lib/agent-wire.ts:158

Model input tokens consumed.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### outputTokens

> **outputTokens**: `number`

Defined in: packages/protocol/src/lib/agent-wire.ts:160

Model output tokens produced.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### toolCalls

> **toolCalls**: [`AgentRunToolCallCounts`](/reference/protocol/interfaces/agentruntoolcallcounts/)

Defined in: packages/protocol/src/lib/agent-wire.ts:154

Tool calls requested and admitted across all turns.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### turns

> **turns**: `number`

Defined in: packages/protocol/src/lib/agent-wire.ts:152

Loop model turns taken.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::
