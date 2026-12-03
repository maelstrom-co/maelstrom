---
editUrl: false
next: false
prev: false
title: "isSettled"
---

> **isSettled**(`run`): `run is SettledAgentRun`

Defined in: packages/client/dist/lib/orchestrator/agent-run-state.d.ts:255

Returns whether the run reached a settled status. A run lost to
`stale_run` or `send_failed` counts as settled even though later events
may still move it on.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Parameters

### run

[`AgentRunState`](/reference/react/type-aliases/agentrunstate/)

## Returns

`run is SettledAgentRun`
