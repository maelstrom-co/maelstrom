---
editUrl: false
next: false
prev: false
title: "RunId"
---

> **RunId** = `Brand`\<`string`, `"RunId"`\>

Defined in: packages/protocol/dist/lib/agent-ids.d.ts:10

Identifies one Agent Run: a single pass of the agent loop from the input
that starts it to its `finished` event. Every event a run emits carries it,
so a client can group streamed text, UI changes and the outcome by run.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::
