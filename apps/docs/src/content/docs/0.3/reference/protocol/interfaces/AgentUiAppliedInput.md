---
editUrl: false
next: false
prev: false
title: "AgentUiAppliedInput"
---

Defined in: packages/protocol/src/lib/agent-wire.ts:216

The browser's acknowledgement that it applied a UI change.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Properties

### actionOutcomes

> **actionOutcomes**: [`AgentActionOutcome`](/reference/protocol/interfaces/agentactionoutcome/)[]

Defined in: packages/protocol/src/lib/agent-wire.ts:229

One outcome per Action in the Execution Plan. Positional: entry i
describes Action i of the Execution Plan.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### batchStatus?

> `optional` **batchStatus?**: `"unknown"` \| `"failed"` \| `"applied"`

Defined in: packages/protocol/src/lib/agent-wire.ts:237

How the change went as a whole. `failed` means the browser refused the
Layout before any Action ran. `unknown` means it may have applied part
of the change, such as an Action that ran before a later one failed.
Clients that omit it leave the Engine to read `actionOutcomes`, where a
failed Action makes the change `unknown`.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### changeId

> **changeId**: [`ChangeId`](/reference/protocol/type-aliases/changeid/)

Defined in: packages/protocol/src/lib/agent-wire.ts:222

Echoes the `changeId` of the applied `ui_change`.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### chart

> **chart**: [`ChartRequest`](/reference/protocol/interfaces/chartrequest/)

Defined in: packages/protocol/src/lib/agent-wire.ts:224

Chart state after the change was applied.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### type

> **type**: `"ui_applied"`

Defined in: packages/protocol/src/lib/agent-wire.ts:218

Member discriminator.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### version

> **version**: `1`

Defined in: packages/protocol/src/lib/agent-wire.ts:220

Agent wire version, always [AGENT\_WIRE\_VERSION](/reference/protocol/variables/agent_wire_version/).

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::
