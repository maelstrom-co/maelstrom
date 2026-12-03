---
editUrl: false
next: false
prev: false
title: "AgentInputAcceptedEvent"
---

> **AgentInputAcceptedEvent** = `object`

Defined in: packages/client/dist/lib/orchestrator/conversation-event.types.d.ts:12

Emitted when the agent accepts an input. It is the only link from the
`inputId` that `sendMessage` returned to the Agent Run that handles it.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Properties

### ack

> **ack**: `string`

Defined in: packages/client/dist/lib/orchestrator/conversation-event.types.d.ts:25

A short acknowledgement of the input the client may show or speak.

***

### disposition

> **disposition**: `AgentDisposition`

Defined in: packages/client/dist/lib/orchestrator/conversation-event.types.d.ts:23

How the agent decided to handle the input.

***

### inputId

> **inputId**: [`MessageId`](/reference/react/type-aliases/messageid/)

Defined in: packages/client/dist/lib/orchestrator/conversation-event.types.d.ts:16

The input the agent accepted, as returned by `sendMessage`.

***

### runId

> **runId**: [`RunId`](/reference/react/type-aliases/runid/) \| `null`

Defined in: packages/client/dist/lib/orchestrator/conversation-event.types.d.ts:21

The Agent Run that handles the input. It is `null` exactly when the
disposition is `noise`, since no run starts then.

***

### type

> **type**: `"accepted"`

Defined in: packages/client/dist/lib/orchestrator/conversation-event.types.d.ts:14

Discriminant, always `'accepted'`.
