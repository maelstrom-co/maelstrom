---
editUrl: false
next: false
prev: false
title: "AgentBudgetResolver"
---

> **AgentBudgetResolver** = (`ctx`) => `Partial`\<[`AgentRunBudgets`](/reference/engine/interfaces/agentrunbudgets/)\> \| `Promise`\<`Partial`\<[`AgentRunBudgets`](/reference/engine/interfaces/agentrunbudgets/)\>\>

Defined in: packages/engine/src/lib/agent-session/agent-config.ts:54

Picks the budgets for one Agent Run. Called once per run before the run
starts. Returned fields replace the Engine defaults, and omitted fields
keep them. The same validation as static budgets applies, so an unknown
field ends the run with an error. A throw or rejection also ends the run
with an error, as does a resolver still pending after the default
`maxElapsedMs` of 120,000 ms. The resolver caps a single run, not
total spend.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Parameters

### ctx

[`AgentRunContext`](/reference/engine/interfaces/agentruncontext/)

## Returns

`Partial`\<[`AgentRunBudgets`](/reference/engine/interfaces/agentrunbudgets/)\> \| `Promise`\<`Partial`\<[`AgentRunBudgets`](/reference/engine/interfaces/agentrunbudgets/)\>\>
