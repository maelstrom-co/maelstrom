---
editUrl: false
next: false
prev: false
title: "AgentConnectionEnvelope"
---

> **AgentConnectionEnvelope** = `HistoryGetMessage` \| `AcknowledgedAssistantMessage` \| `AssistantInjectionMessage`

Defined in: packages/engine/src/lib/agent-connection-envelope.ts:24

A client Envelope that [handleAgentConnectionEnvelope](/reference/engine/functions/handleagentconnectionenvelope/) answers from an
open [AgentConnection](/reference/engine/interfaces/agentconnection/): a history read, an acknowledged assistant
injection, or a legacy fire-and-forget assistant injection.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::
