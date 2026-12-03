---
editUrl: false
next: false
prev: false
title: "OrchestratorAgent"
---

> **OrchestratorAgent** = `object`

Defined in: packages/client/src/lib/orchestrator/conversation-event.types.ts:192

The Orchestrator's view of its Agent Session conversation.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Properties

### events

> `readonly` **events**: [`EventSubscriber`](/reference/client/interfaces/eventsubscriber/)\<[`AgentConversationEvents`](/reference/client/type-aliases/agentconversationevents/)\>

Defined in: packages/client/src/lib/orchestrator/conversation-event.types.ts:194

Raw agent events, subscribed through `events.on(type, handler)`.

***

### history

> `readonly` **history**: `Store`\<[`AgentHistorySnapshot`](/reference/client/type-aliases/agenthistorysnapshot/)\>

Defined in: packages/client/src/lib/orchestrator/conversation-event.types.ts:206

The session's conversation history, kept live while Agent Runs stream.
Read once the connection is connected and the store has a subscriber,
read again on every reconnect, and cleared when the connector is
replaced.

***

### runs

> `readonly` **runs**: `Store`\<[`AgentRunsSnapshot`](/reference/client/type-aliases/agentrunssnapshot/)\>

Defined in: packages/client/src/lib/orchestrator/conversation-event.types.ts:199

Agent Run state of every input sent through `sendMessage`, capped at the
20 latest inputs.
