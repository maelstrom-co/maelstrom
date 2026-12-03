---
editUrl: false
next: false
prev: false
title: "AgentErrorEvent"
---

Defined in: packages/protocol/src/lib/agent-wire.ts:494

A failure the Engine detects after the frame decoded that is not the run's
own ending, such as an unknown `ui_applied` or a failed UI change of a
`ui_only` or agent run.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Properties

### changeId?

> `optional` **changeId?**: [`ChangeId`](/reference/protocol/type-aliases/changeid/)

Defined in: packages/protocol/src/lib/agent-wire.ts:506

The UI change the failure belongs to: the change a failed `ui_applied`
refers to, or a change of a `ui_only` or agent run whose planning failed
or whose acknowledgement timed out.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### code?

> `optional` **code?**: `string`

Defined in: packages/protocol/src/lib/agent-wire.ts:518

Optional machine-readable failure kind with no closed taxonomy.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### error

> **error**: `string`

Defined in: packages/protocol/src/lib/agent-wire.ts:516

Human-readable failure description.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### inputId?

> `optional` **inputId?**: [`MessageId`](/reference/protocol/type-aliases/messageid/)

Defined in: packages/protocol/src/lib/agent-wire.ts:500

The offending input, when there is one.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### runId?

> `optional` **runId?**: [`RunId`](/reference/protocol/type-aliases/runid/)

Defined in: packages/protocol/src/lib/agent-wire.ts:514

The run whose UI change failed, on a `ui_only` or agent run. On a
`ui_only` run the event precedes that run's `finished`. On an agent run it
can arrive after that run's `finished`. Its `changeId` may name a change
that no `ui_change` carried, because a change is named before it is
planned.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### type

> **type**: `"error"`

Defined in: packages/protocol/src/lib/agent-wire.ts:496

Member discriminator.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### version

> **version**: `1`

Defined in: packages/protocol/src/lib/agent-wire.ts:498

Agent wire version, always [AGENT\_WIRE\_VERSION](/reference/protocol/variables/agent_wire_version/).

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::
