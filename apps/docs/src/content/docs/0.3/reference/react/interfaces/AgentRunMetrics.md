---
editUrl: false
next: false
prev: false
title: "AgentRunMetrics"
---

Defined in: packages/protocol/dist/lib/agent-wire.d.ts:131

Counters describing the cost of one Agent Run.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Properties

### elapsedMs

> **elapsedMs**: `number`

Defined in: packages/protocol/dist/lib/agent-wire.d.ts:137

Wall-clock duration of the run in milliseconds.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### inputTokens

> **inputTokens**: `number`

Defined in: packages/protocol/dist/lib/agent-wire.d.ts:139

Model input tokens consumed.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### outputTokens

> **outputTokens**: `number`

Defined in: packages/protocol/dist/lib/agent-wire.d.ts:141

Model output tokens produced.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### toolCalls

> **toolCalls**: `AgentRunToolCallCounts`

Defined in: packages/protocol/dist/lib/agent-wire.d.ts:135

Tool calls requested and admitted across all turns.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### turns

> **turns**: `number`

Defined in: packages/protocol/dist/lib/agent-wire.d.ts:133

Loop model turns taken.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::
