---
editUrl: false
next: false
prev: false
title: "AgentActionOutcome"
---

Defined in: packages/protocol/src/lib/agent-wire.ts:103

Outcome of one Action from an Execution Plan.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Properties

### error?

> `optional` **error?**: `string`

Defined in: packages/protocol/src/lib/agent-wire.ts:107

Human-readable failure description when the Action failed.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### ok

> **ok**: `boolean`

Defined in: packages/protocol/src/lib/agent-wire.ts:105

Whether the Action ran without error.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::
