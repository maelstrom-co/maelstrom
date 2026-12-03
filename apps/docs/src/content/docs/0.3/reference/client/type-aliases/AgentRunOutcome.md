---
editUrl: false
next: false
prev: false
title: "AgentRunOutcome"
---

> **AgentRunOutcome** = `object`

Defined in: packages/client/src/lib/orchestrator/agent-run-state.ts:33

How an Agent Run ended, as the agent reported it.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Properties

### metrics

> `readonly` **metrics**: `Readonly`\<`AgentRunMetrics`\>

Defined in: packages/client/src/lib/orchestrator/agent-run-state.ts:37

Cost counters for the run.

***

### reason

> `readonly` **reason**: `AgentFinishReason`

Defined in: packages/client/src/lib/orchestrator/agent-run-state.ts:35

Why the run ended.

***

### screenUnconfirmed?

> `readonly` `optional` **screenUnconfirmed?**: `true`

Defined in: packages/client/src/lib/orchestrator/agent-run-state.ts:44

Present and `true` only on a finished `ui_only` run whose plan changed
nothing while the screen was unconfirmed, because an earlier change was
never acknowledged. The reply holds, but the screen is not known to match
it.
