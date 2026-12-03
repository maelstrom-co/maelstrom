---
editUrl: false
next: false
prev: false
title: "AgentMessageEvent"
---

Defined in: packages/protocol/src/lib/agent-wire.ts:346

A streamed fragment of the loop model's text.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Properties

### delta

> **delta**: `string`

Defined in: packages/protocol/src/lib/agent-wire.ts:356

Next fragment of text.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### runId

> **runId**: [`RunId`](/reference/protocol/type-aliases/runid/)

Defined in: packages/protocol/src/lib/agent-wire.ts:352

The Agent Run producing the text.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### turnId

> **turnId**: `string`

Defined in: packages/protocol/src/lib/agent-wire.ts:354

The model turn this fragment belongs to.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### type

> **type**: `"message"`

Defined in: packages/protocol/src/lib/agent-wire.ts:348

Member discriminator.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### version

> **version**: `1`

Defined in: packages/protocol/src/lib/agent-wire.ts:350

Agent wire version, always [AGENT\_WIRE\_VERSION](/reference/protocol/variables/agent_wire_version/).

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::
