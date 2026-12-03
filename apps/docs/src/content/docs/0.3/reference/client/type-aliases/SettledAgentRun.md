---
editUrl: false
next: false
prev: false
title: "SettledAgentRun"
---

> **SettledAgentRun** = [`AgentRunFinished`](/reference/client/type-aliases/agentrunfinished/) \| [`AgentRunIgnored`](/reference/client/type-aliases/agentrunignored/) \| [`AgentRunFailed`](/reference/client/type-aliases/agentrunfailed/) \| [`AgentRunLost`](/reference/client/type-aliases/agentrunlost/) \| [`AgentRunNotSubmitted`](/reference/client/type-aliases/agentrunnotsubmitted/)

Defined in: packages/client/src/lib/orchestrator/agent-run-state.ts:277

An Agent Run state whose status no longer changes on its own.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::
