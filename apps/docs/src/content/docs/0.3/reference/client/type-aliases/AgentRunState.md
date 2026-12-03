---
editUrl: false
next: false
prev: false
title: "AgentRunState"
---

> **AgentRunState** = [`AgentRunPending`](/reference/client/type-aliases/agentrunpending/) \| [`AgentRunWorking`](/reference/client/type-aliases/agentrunworking/) \| [`AgentRunStreaming`](/reference/client/type-aliases/agentrunstreaming/) \| [`AgentRunFinished`](/reference/client/type-aliases/agentrunfinished/) \| [`AgentRunIgnored`](/reference/client/type-aliases/agentrunignored/) \| [`AgentRunFailed`](/reference/client/type-aliases/agentrunfailed/) \| [`AgentRunLost`](/reference/client/type-aliases/agentrunlost/) \| [`AgentRunNotSubmitted`](/reference/client/type-aliases/agentrunnotsubmitted/)

Defined in: packages/client/src/lib/orchestrator/agent-run-state.ts:255

Everything known about one input and the Agent Run that handles it.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::
