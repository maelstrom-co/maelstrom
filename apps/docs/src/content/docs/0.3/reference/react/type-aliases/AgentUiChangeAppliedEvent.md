---
editUrl: false
next: false
prev: false
title: "AgentUiChangeAppliedEvent"
---

> **AgentUiChangeAppliedEvent** = `object`

Defined in: packages/client/dist/lib/orchestrator/conversation-event.types.d.ts:37

Emitted once per agent UI change after the Orchestrator finished applying
it. It is a notification only, listeners can alter neither the apply nor
the acknowledgement. The change is acknowledged to the agent unless its
Agent Session ended or the send failed, and its outcomes may report failed
Actions. A change still applying when the conversation is lost to
`disconnected` or `connector_replaced` is applied but reports no event.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Properties

### actionOutcomes

> **actionOutcomes**: readonly `Readonly`\<`AgentActionOutcome`\>[]

Defined in: packages/client/dist/lib/orchestrator/conversation-event.types.d.ts:48

Outcome of each Action in Execution Plan order, as computed for the
acknowledgement, whether or not it was sent.

***

### changeId

> **changeId**: [`ChangeId`](/reference/react/type-aliases/changeid/)

Defined in: packages/client/dist/lib/orchestrator/conversation-event.types.d.ts:43

The change the agent sent, as echoed in its acknowledgement.

***

### runId

> **runId**: [`RunId`](/reference/react/type-aliases/runid/) \| `null`

Defined in: packages/client/dist/lib/orchestrator/conversation-event.types.d.ts:41

The Agent Run that caused the change, or `null` outside any run.

***

### type

> **type**: `"ui_change"`

Defined in: packages/client/dist/lib/orchestrator/conversation-event.types.d.ts:39

Discriminant, always `'ui_change'`.
