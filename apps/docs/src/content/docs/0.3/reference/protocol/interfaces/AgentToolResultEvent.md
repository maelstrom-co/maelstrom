---
editUrl: false
next: false
prev: false
title: "AgentToolResultEvent"
---

Defined in: packages/protocol/src/lib/agent-wire.ts:618

A breadcrumb that a tool call settled.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Properties

### callId

> **callId**: [`CallId`](/reference/protocol/type-aliases/callid/)

Defined in: packages/protocol/src/lib/agent-wire.ts:628

Echoes the `callId` of the `tool_call` event.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### name

> **name**: `string`

Defined in: packages/protocol/src/lib/agent-wire.ts:630

Name of the tool that was called.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### ok

> **ok**: `boolean`

Defined in: packages/protocol/src/lib/agent-wire.ts:632

Whether the tool call succeeded.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### runId

> **runId**: [`RunId`](/reference/protocol/type-aliases/runid/)

Defined in: packages/protocol/src/lib/agent-wire.ts:624

The Agent Run that made the call.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### summary

> **summary**: `string`

Defined in: packages/protocol/src/lib/agent-wire.ts:637

Short description of the outcome, not whitespace-only and at most 200
characters. For a failed call it describes the failure.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### turnId

> **turnId**: `string`

Defined in: packages/protocol/src/lib/agent-wire.ts:626

The model turn that issued the call.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### type

> **type**: `"tool_result"`

Defined in: packages/protocol/src/lib/agent-wire.ts:620

Member discriminator.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### version

> **version**: `1`

Defined in: packages/protocol/src/lib/agent-wire.ts:622

Agent wire version, always [AGENT\_WIRE\_VERSION](/reference/protocol/variables/agent_wire_version/).

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::
