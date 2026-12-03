---
editUrl: false
next: false
prev: false
title: "RunIdSchema"
---

> `const` **RunIdSchema**: `ZodPipe`\<`ZodString`, `ZodTransform`\<[`RunId`](/reference/protocol/type-aliases/runid/), `string`\>\>

Defined in: packages/protocol/src/lib/agent-ids.ts:37

Wire-format Zod parser for [RunId](/reference/protocol/variables/runid/). Rejects empty and whitespace-only
strings like [RunId](/reference/protocol/variables/runid/) does and carries the brand on its output.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::
