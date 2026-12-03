---
editUrl: false
next: false
prev: false
title: "AgentInputAcceptedEvent"
---

> **AgentInputAcceptedEvent** = `object`

Defined in: packages/client/src/lib/orchestrator/conversation-event.types.ts:25

Emitted when the agent accepts an input. It is the only link from the
`inputId` that `sendMessage` returned to the Agent Run that handles it.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Properties

### ack

> **ack**: `string`

Defined in: packages/client/src/lib/orchestrator/conversation-event.types.ts:38

A short acknowledgement of the input the client may show or speak.

***

### disposition

> **disposition**: `AgentDisposition`

Defined in: packages/client/src/lib/orchestrator/conversation-event.types.ts:36

How the agent decided to handle the input.

***

### inputId

> **inputId**: [`MessageId`](/reference/client/type-aliases/messageid/)

Defined in: packages/client/src/lib/orchestrator/conversation-event.types.ts:29

The input the agent accepted, as returned by `sendMessage`.

***

### runId

> **runId**: `RunId` \| `null`

Defined in: packages/client/src/lib/orchestrator/conversation-event.types.ts:34

The Agent Run that handles the input. It is `null` exactly when the
disposition is `noise`, since no run starts then.

***

### type

> **type**: `"accepted"`

Defined in: packages/client/src/lib/orchestrator/conversation-event.types.ts:27

Discriminant, always `'accepted'`.
