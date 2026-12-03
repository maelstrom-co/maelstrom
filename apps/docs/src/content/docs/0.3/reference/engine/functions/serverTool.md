---
editUrl: false
next: false
prev: false
title: "serverTool"
---

> **serverTool**\<`Input`, `Output`\>(`definition`): [`ServerTool`](/reference/engine/interfaces/servertool/)\<`Input`, `Output`\>

Defined in: packages/engine/src/lib/agent-session/server-tool.ts:123

Declares a Server Tool, inferring input and output types and applying
defaults: `locus` `server`, `sideEffect` `non_idempotent` and `approval`
`never`. Register it through the `tools` field of the Engine `agent`
config.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Type Parameters

### Input

`Input`

### Output

`Output`

## Parameters

### definition

[`ServerToolDefinition`](/reference/engine/type-aliases/servertooldefinition/)\<`Input`, `Output`\>

## Returns

[`ServerTool`](/reference/engine/interfaces/servertool/)\<`Input`, `Output`\>

## Example

```ts
const latestOrder = serverTool({
  name: 'latest_order',
  description: 'Returns the latest order of the signed-in user',
  input: z.object({}),
  output: z.object({ orderId: z.string() }),
  sideEffect: 'read_only',
  execute: (_input, ctx) => orders.latestFor(ctx.user, ctx.signal),
  summarize: (order) => `Order ${order.orderId}`,
});
```

 The agent loop is experimental in 0.3 and may change in any minor release.
