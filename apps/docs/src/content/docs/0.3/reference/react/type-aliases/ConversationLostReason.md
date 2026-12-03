---
editUrl: false
next: false
prev: false
title: "ConversationLostReason"
---

> **ConversationLostReason** = `"disconnected"` \| `"connector_replaced"` \| `"stale_run"`

Defined in: packages/client/dist/lib/orchestrator/conversation-event.types.d.ts:58

Why the Agent Session conversation can no longer continue.

- `'disconnected'`: the transport closed, or the Orchestrator disconnected.
- `'connector_replaced'`: the Orchestrator switched to a different connector.
- `'stale_run'`: an input or Agent Run saw no progress within the
  `agentRunStaleTimeoutMs` silence window.
