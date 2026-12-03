---
editUrl: false
next: false
prev: false
title: "AgentToolCallEvent"
---

Defined in: packages/protocol/src/lib/agent-wire.ts:570

A breadcrumb that the loop model called a tool.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Properties

### callId

> **callId**: [`CallId`](/reference/protocol/type-aliases/callid/)

Defined in: packages/protocol/src/lib/agent-wire.ts:580

Id that pairs this call with its `tool_result` event.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### name

> **name**: `string`

Defined in: packages/protocol/src/lib/agent-wire.ts:582

Name of the tool that was called.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### runId

> **runId**: [`RunId`](/reference/protocol/type-aliases/runid/)

Defined in: packages/protocol/src/lib/agent-wire.ts:576

The Agent Run making the call.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### turnId

> **turnId**: `string`

Defined in: packages/protocol/src/lib/agent-wire.ts:578

The model turn that issued the call.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### type

> **type**: `"tool_call"`

Defined in: packages/protocol/src/lib/agent-wire.ts:572

Member discriminator.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### version

> **version**: `1`

Defined in: packages/protocol/src/lib/agent-wire.ts:574

Agent wire version, always [AGENT\_WIRE\_VERSION](/reference/protocol/variables/agent_wire_version/).

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::
