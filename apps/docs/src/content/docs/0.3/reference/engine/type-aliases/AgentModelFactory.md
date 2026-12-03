---
editUrl: false
next: false
prev: false
title: "AgentModelFactory"
---

> **AgentModelFactory** = (`ctx`) => `AnyTextAdapter` \| `Promise`\<`AnyTextAdapter`\>

Defined in: packages/engine/src/lib/agent-session/agent-config.ts:39

Picks the text adapter for one Agent Run. Called once per run before the
run starts, and the returned adapter serves every model turn of that run.
For a per-turn model choice, return a delegating adapter that picks an
inner adapter per call. A throw, a rejection, or a value without a
`chatStream` method ends the run with an error before it starts. So does a
factory still pending after the run's `maxElapsedMs`, or after the default
120,000 ms when budgets come from a resolver. Its late result is discarded.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Parameters

### ctx

[`AgentRunContext`](/reference/engine/interfaces/agentruncontext/)

## Returns

`AnyTextAdapter` \| `Promise`\<`AnyTextAdapter`\>
