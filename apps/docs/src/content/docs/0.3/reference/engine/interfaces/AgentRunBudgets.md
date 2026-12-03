---
editUrl: false
next: false
prev: false
title: "AgentRunBudgets"
---

Defined in: packages/engine/src/lib/agent-session/agent-run.ts:26

Caps on one Agent Run. A run that reaches any cap stops with
BUDGET\_CLOSING\_MESSAGE and a `budget` AgentRunFinished.
The values are frozen for the run and never reach a prompt or tool
arguments. A zero or `NaN` cap refuses the run before any model call.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Properties

### maxElapsedMs

> `readonly` **maxElapsedMs**: `number`

Defined in: packages/engine/src/lib/agent-session/agent-run.ts:30

Longest wall-clock duration of the run, in milliseconds, measured on AgentRunClock.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### maxTokens

> `readonly` **maxTokens**: `number`

Defined in: packages/engine/src/lib/agent-session/agent-run.ts:36

Most input plus output tokens the run may spend, summed over every
provider call. `Infinity` disables the cap, so unknown usage no longer
blocks tools.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### maxToolCalls

> `readonly` **maxToolCalls**: `number`

Defined in: packages/engine/src/lib/agent-session/agent-run.ts:38

Most tool calls the run may make across all turns.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

***

### maxTurns

> `readonly` **maxTurns**: `number`

Defined in: packages/engine/src/lib/agent-session/agent-run.ts:28

Most model turns the run may take.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::
