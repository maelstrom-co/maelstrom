---
editUrl: false
next: false
prev: false
title: "ServerToolDefinition"
---

> **ServerToolDefinition**\<`Input`, `Output`\> = `Omit`\<[`ServerTool`](/reference/engine/interfaces/servertool/)\<`Input`, `Output`\>, `"locus"` \| `"sideEffect"` \| `"approval"`\> & `Partial`\<`Pick`\<[`ServerTool`](/reference/engine/interfaces/servertool/)\<`Input`, `Output`\>, `"locus"` \| `"sideEffect"` \| `"approval"`\>\>

Defined in: packages/engine/src/lib/agent-session/server-tool.ts:82

The fields an author writes. `locus`, `sideEffect` and `approval` are optional.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Type Parameters

### Input

`Input`

### Output

`Output`
