---
editUrl: false
next: false
prev: false
title: "AgentAcceptedEvent"
---

Defined in: packages/protocol/src/lib/agent-wire.ts:311

The Engine's decision about an input.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Properties

### ack

> **ack**: `string`

Defined in: packages/protocol/src/lib/agent-wire.ts:326

Short acknowledgement text.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### disposition

> **disposition**: `"ui_only"` \| `"agent"` \| `"amend"` \| `"independent"` \| `"answer"` \| `"supersede"` \| `"noise"`

Defined in: packages/protocol/src/lib/agent-wire.ts:324

How the input is handled.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### inputId

> **inputId**: [`MessageId`](/reference/protocol/type-aliases/messageid/)

Defined in: packages/protocol/src/lib/agent-wire.ts:317

The input that was accepted.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### runId

> **runId**: [`RunId`](/reference/protocol/type-aliases/runid/) \| `null`

Defined in: packages/protocol/src/lib/agent-wire.ts:322

The Agent Run that handles the input, or `null` when the disposition
starts no run (`noise`).

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### type

> **type**: `"accepted"`

Defined in: packages/protocol/src/lib/agent-wire.ts:313

Member discriminator.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### version

> **version**: `1`

Defined in: packages/protocol/src/lib/agent-wire.ts:315

Agent wire version, always [AGENT\_WIRE\_VERSION](/reference/protocol/variables/agent_wire_version/).

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::
