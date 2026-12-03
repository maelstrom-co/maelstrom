---
editUrl: false
next: false
prev: false
title: "AgentRunLostReason"
---

> **AgentRunLostReason** = [`ConversationLostReason`](/reference/react/type-aliases/conversationlostreason/) \| `"send_failed"`

Defined in: packages/client/dist/lib/orchestrator/agent-run-state.d.ts:68

Why an input or its Agent Run was lost. The conversation reasons come from
`conversation_lost`. `send_failed` means the transport refused the input
frame, so whether the agent saw it is unknown.

`stale_run` and `send_failed` are recoverable: later events for the input
still move its state on. `disconnected` and `connector_replaced` are final.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::
