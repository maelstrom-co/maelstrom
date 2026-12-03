---
editUrl: false
next: false
prev: false
title: "AgentInputMessage"
---

Defined in: packages/protocol/src/lib/envelope.ts:146

A `client.agent.input` frame: carries one [AgentInput](/reference/protocol/type-aliases/agentinput/) from a client
to the Agent Session of `sessionId`. The inner input keeps its own `type`
discriminator, which cannot collide with transport frame types.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Properties

### id

> **id**: [`MessageId`](/reference/protocol/type-aliases/messageid/)

Defined in: packages/protocol/src/lib/envelope.ts:153

Identifies this frame on the transport. Agent correlation uses the inner
`inputId` and `changeId` fields.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### input

> **input**: [`AgentInput`](/reference/protocol/type-aliases/agentinput/)

Defined in: packages/protocol/src/lib/envelope.ts:157

The agent input carried by this frame.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### sessionId

> **sessionId**: [`SessionId`](/reference/protocol/type-aliases/sessionid/)

Defined in: packages/protocol/src/lib/envelope.ts:155

Session whose Agent Session receives the input.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### type

> **type**: `"client.agent.input"`

Defined in: packages/protocol/src/lib/envelope.ts:148

Frame discriminator.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::
