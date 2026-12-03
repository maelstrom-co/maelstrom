---
editUrl: false
next: false
prev: false
title: "AgentMessageSubmission"
---

> **AgentMessageSubmission** = `object`

Defined in: packages/client/src/lib/orchestrator/conversation-event.types.ts:214

What `orchestrator.sendMessage` returns.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Properties

### inputId

> `readonly` **inputId**: [`MessageId`](/reference/client/type-aliases/messageid/)

Defined in: packages/client/src/lib/orchestrator/conversation-event.types.ts:216

The input id the agent's events for this message carry.

***

### result

> `readonly` **result**: `Promise`\<[`SettledAgentRun`](/reference/client/type-aliases/settledagentrun/)\>

Defined in: packages/client/src/lib/orchestrator/conversation-event.types.ts:222

The input's Agent Run state at the moment it settled. Settles exactly
once and never rejects. Later events may still change the run in the
store, for example after a `stale_run` loss.
