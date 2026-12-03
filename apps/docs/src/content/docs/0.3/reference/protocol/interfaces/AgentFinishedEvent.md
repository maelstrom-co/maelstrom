---
editUrl: false
next: false
prev: false
title: "AgentFinishedEvent"
---

Defined in: packages/protocol/src/lib/agent-wire.ts:428

The end of an Agent Run with its structured outcome.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Properties

### code?

> `optional` **code?**: `string`

Defined in: packages/protocol/src/lib/agent-wire.ts:455

Optional machine-readable failure kind with no closed taxonomy, same
meaning as on the `error` event.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### error?

> `optional` **error?**: `string`

Defined in: packages/protocol/src/lib/agent-wire.ts:450

Human-readable failure description when `ok` is `false`.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### metrics

> **metrics**: [`AgentRunMetrics`](/reference/protocol/interfaces/agentrunmetrics/)

Defined in: packages/protocol/src/lib/agent-wire.ts:448

Cost counters for the run.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### ok

> **ok**: `boolean`

Defined in: packages/protocol/src/lib/agent-wire.ts:439

`true` when the run ended as intended (`completed`, `waiting`), `false`
for `cancelled`, `budget` and `error`.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### reason

> **reason**: `"error"` \| `"completed"` \| `"waiting"` \| `"cancelled"` \| `"budget"`

Defined in: packages/protocol/src/lib/agent-wire.ts:441

Why the run ended.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### reply?

> `optional` **reply?**: `string`

Defined in: packages/protocol/src/lib/agent-wire.ts:446

Full text of the final reply, or the closing message on a budget ending.
Absent when the run failed, was cancelled or ended without text.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### runId

> **runId**: [`RunId`](/reference/protocol/type-aliases/runid/)

Defined in: packages/protocol/src/lib/agent-wire.ts:434

The Agent Run that ended.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### screenUnconfirmed?

> `optional` **screenUnconfirmed?**: `true`

Defined in: packages/protocol/src/lib/agent-wire.ts:462

Present and `true` only on a successful `ui_only` run whose plan changed
nothing while the screen was unconfirmed, because an earlier change was
never acknowledged. The reply holds, but the screen is not known to match
it. Its absence confirms the screen only on a `ui_only` run.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### type

> **type**: `"finished"`

Defined in: packages/protocol/src/lib/agent-wire.ts:430

Member discriminator.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### version

> **version**: `1`

Defined in: packages/protocol/src/lib/agent-wire.ts:432

Agent wire version, always [AGENT\_WIRE\_VERSION](/reference/protocol/variables/agent_wire_version/).

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::
