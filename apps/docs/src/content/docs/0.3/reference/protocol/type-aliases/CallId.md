---
editUrl: false
next: false
prev: false
title: "CallId"
---

> **CallId** = [`Brand`](/reference/protocol/type-aliases/brand/)\<`string`, `"CallId"`\>

Defined in: packages/protocol/src/lib/agent-ids.ts:54

Identifies one call the agent loop makes, such as a server tool call or a
question it expects the user to answer. Server tool calls and
answer-awaiting calls share one id space within a run. Deliberately distinct from
[ToolCallId](/reference/protocol/type-aliases/toolcallid/): a realtime provider's tool call ids and agent loop call
ids are separate id spaces that can meet in one session.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::
