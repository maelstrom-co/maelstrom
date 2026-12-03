---
editUrl: false
next: false
prev: false
title: "AgentEvent"
---

> **AgentEvent** = [`AgentPlaceholderEvent`](/reference/protocol/interfaces/agentplaceholderevent/) \| [`AgentAcceptedEvent`](/reference/protocol/interfaces/agentacceptedevent/) \| [`AgentMessageEvent`](/reference/protocol/interfaces/agentmessageevent/) \| [`AgentUiChangeEvent`](/reference/protocol/interfaces/agentuichangeevent/) \| [`AgentFinishedEvent`](/reference/protocol/interfaces/agentfinishedevent/) \| [`AgentErrorEvent`](/reference/protocol/interfaces/agenterrorevent/) \| [`AgentStartedEvent`](/reference/protocol/interfaces/agentstartedevent/) \| [`AgentToolCallEvent`](/reference/protocol/interfaces/agenttoolcallevent/) \| [`AgentToolResultEvent`](/reference/protocol/interfaces/agenttoolresultevent/) \| [`AgentHistoryEvent`](/reference/protocol/interfaces/agenthistoryevent/)

Defined in: packages/protocol/src/lib/agent-wire.ts:695

Every event the Engine may send on the agent event stream.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::
