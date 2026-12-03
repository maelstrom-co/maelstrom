---
editUrl: false
next: false
prev: false
title: "AgentRunToolCallCounts"
---

Defined in: packages/protocol/src/lib/agent-wire.ts:123

Tool call counts of one Agent Run.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Properties

### admitted

> **admitted**: `number`

Defined in: packages/protocol/src/lib/agent-wire.ts:130

Tool calls the run's policy let through. A call admitted by the policy
still counts when its arguments are rejected afterwards.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### requested

> **requested**: `number`

Defined in: packages/protocol/src/lib/agent-wire.ts:125

Tool calls the model requested, including the ones the run refused.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::
