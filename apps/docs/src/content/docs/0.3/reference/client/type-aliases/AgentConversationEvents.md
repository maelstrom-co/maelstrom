---
editUrl: false
next: false
prev: false
title: "AgentConversationEvents"
---

> **AgentConversationEvents** = `object`

Defined in: packages/client/src/lib/orchestrator/conversation-event.types.ts:148

Events the Orchestrator emits for the Agent Session conversation.
Subscribe through `orchestrator.agent.events.on(...)`.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Properties

### accepted

> **accepted**: [`AgentInputAcceptedEvent`](/reference/client/type-aliases/agentinputacceptedevent/)

Defined in: packages/client/src/lib/orchestrator/conversation-event.types.ts:150

Fires when the agent accepts an input, naming the run that handles it.

***

### conversation\_lost

> **conversation\_lost**: [`ConversationLostEvent`](/reference/client/type-aliases/conversationlostevent/)

Defined in: packages/client/src/lib/orchestrator/conversation-event.types.ts:174

Fires when the conversation is lost to a disconnect or connector
replacement, after which no further events arrive from that session. Also
fires with reason `stale_run` when an input or Agent Run goes silent. Late
events for that run may still arrive and a `ui_applied` for a change
still being applied is dropped.

***

### error

> **error**: `AgentErrorEvent`

Defined in: packages/client/src/lib/orchestrator/conversation-event.types.ts:166

Fires when the agent reports a failure that is not an Agent Run's own
ending, such as an admission rejection. It carries the `inputId` when the
failure relates to an input. It also reports a failed loop-driven UI change
of an Agent Run, named by `runId` and `changeId`, which can arrive mid-run
or after that run's `finished`.

***

### finished

> **finished**: `AgentFinishedEvent`

Defined in: packages/client/src/lib/orchestrator/conversation-event.types.ts:158

Fires when an Agent Run ends, whatever the reason.

***

### message

> **message**: `AgentMessageEvent`

Defined in: packages/client/src/lib/orchestrator/conversation-event.types.ts:156

Fires when the agent sends a conversational message for the user.

***

### placeholder

> **placeholder**: `AgentPlaceholderEvent`

Defined in: packages/client/src/lib/orchestrator/conversation-event.types.ts:154

Fires when the agent sends a placeholder to show while it works.

***

### ui\_change

> **ui\_change**: [`AgentUiChangeAppliedEvent`](/reference/client/type-aliases/agentuichangeappliedevent/)

Defined in: packages/client/src/lib/orchestrator/conversation-event.types.ts:152

Fires once for each UI change after the Orchestrator applied it.
