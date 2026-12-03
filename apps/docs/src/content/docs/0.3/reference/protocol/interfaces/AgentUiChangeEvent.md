---
editUrl: false
next: false
prev: false
title: "AgentUiChangeEvent"
---

Defined in: packages/protocol/src/lib/agent-wire.ts:376

A UI change for the browser to apply.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Properties

### changeId

> **changeId**: [`ChangeId`](/reference/protocol/type-aliases/changeid/)

Defined in: packages/protocol/src/lib/agent-wire.ts:384

Id the browser echoes when it acknowledges the change.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### response

> **response**: [`MaelstromResponse`](/reference/protocol/interfaces/maelstromresponse/)

Defined in: packages/protocol/src/lib/agent-wire.ts:389

The [MaelstromResponse](/reference/protocol/interfaces/maelstromresponse/) to apply: layout first, then the Execution
Plan.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### runId

> **runId**: [`RunId`](/reference/protocol/type-aliases/runid/) \| `null`

Defined in: packages/protocol/src/lib/agent-wire.ts:382

The Agent Run that caused the change, or `null` outside any run.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### type

> **type**: `"ui_change"`

Defined in: packages/protocol/src/lib/agent-wire.ts:378

Member discriminator.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### version

> **version**: `1`

Defined in: packages/protocol/src/lib/agent-wire.ts:380

Agent wire version, always [AGENT\_WIRE\_VERSION](/reference/protocol/variables/agent_wire_version/).

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::
