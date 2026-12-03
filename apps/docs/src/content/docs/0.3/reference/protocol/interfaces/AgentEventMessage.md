---
editUrl: false
next: false
prev: false
title: "AgentEventMessage"
---

Defined in: packages/protocol/src/lib/envelope.ts:425

An `engine.agent.event` frame: carries one [AgentEvent](/reference/protocol/type-aliases/agentevent/) from the Agent
Session of `sessionId` to its client. Events are streamed and correlate to
inputs through the inner event's `inputId` or `changeId`, not to a request,
so the frame carries its own `id` rather than a `requestId`.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Properties

### event

> **event**: [`AgentEvent`](/reference/protocol/type-aliases/agentevent/)

Defined in: packages/protocol/src/lib/envelope.ts:436

The agent event carried by this frame.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### id

> **id**: [`MessageId`](/reference/protocol/type-aliases/messageid/)

Defined in: packages/protocol/src/lib/envelope.ts:432

Identifies this frame on the transport. Agent correlation uses the inner
`inputId` and `changeId` fields.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### sessionId

> **sessionId**: [`SessionId`](/reference/protocol/type-aliases/sessionid/)

Defined in: packages/protocol/src/lib/envelope.ts:434

Session whose Agent Session emitted the event.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### type

> **type**: `"engine.agent.event"`

Defined in: packages/protocol/src/lib/envelope.ts:427

Frame discriminator.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::
