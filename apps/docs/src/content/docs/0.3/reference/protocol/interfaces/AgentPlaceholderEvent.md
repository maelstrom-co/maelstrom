---
editUrl: false
next: false
prev: false
title: "AgentPlaceholderEvent"
---

Defined in: packages/protocol/src/lib/agent-wire.ts:274

Immediate feedback for an input.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Properties

### inputId

> **inputId**: [`MessageId`](/reference/protocol/type-aliases/messageid/)

Defined in: packages/protocol/src/lib/agent-wire.ts:280

The input this placeholder answers.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### text

> **text**: `string`

Defined in: packages/protocol/src/lib/agent-wire.ts:282

Text to show while the input is being handled.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### type

> **type**: `"placeholder"`

Defined in: packages/protocol/src/lib/agent-wire.ts:276

Member discriminator.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### version

> **version**: `1`

Defined in: packages/protocol/src/lib/agent-wire.ts:278

Agent wire version, always [AGENT\_WIRE\_VERSION](/reference/protocol/variables/agent_wire_version/).

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::
