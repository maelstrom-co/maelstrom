---
editUrl: false
next: false
prev: false
title: "CallIdSchema"
---

> `const` **CallIdSchema**: `ZodPipe`\<`ZodString`, `ZodTransform`\<[`CallId`](/reference/protocol/type-aliases/callid/), `string`\>\>

Defined in: packages/protocol/src/lib/agent-ids.ts:80

Wire-format Zod parser for [CallId](/reference/protocol/variables/callid/). Rejects empty and
whitespace-only strings like [CallId](/reference/protocol/variables/callid/) does and carries the brand on
its output.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::
