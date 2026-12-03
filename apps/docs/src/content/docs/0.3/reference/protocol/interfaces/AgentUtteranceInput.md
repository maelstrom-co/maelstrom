---
editUrl: false
next: false
prev: false
title: "AgentUtteranceInput"
---

Defined in: packages/protocol/src/lib/agent-wire.ts:182

A user utterance sent to the agent.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Properties

### chart

> **chart**: [`ChartRequest`](/reference/protocol/interfaces/chartrequest/)

Defined in: packages/protocol/src/lib/agent-wire.ts:192

Current Chart state when the user spoke.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### inputId

> **inputId**: [`MessageId`](/reference/protocol/type-aliases/messageid/)

Defined in: packages/protocol/src/lib/agent-wire.ts:188

Client-assigned id for deduplication and correlation.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### source

> **source**: `"text"` \| `"voice"`

Defined in: packages/protocol/src/lib/agent-wire.ts:194

Whether the text was typed or transcribed from voice.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### text

> **text**: `string`

Defined in: packages/protocol/src/lib/agent-wire.ts:190

What the user said or typed.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### type

> **type**: `"utterance"`

Defined in: packages/protocol/src/lib/agent-wire.ts:184

Member discriminator.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### version

> **version**: `1`

Defined in: packages/protocol/src/lib/agent-wire.ts:186

Agent wire version, always [AGENT\_WIRE\_VERSION](/reference/protocol/variables/agent_wire_version/).

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::
