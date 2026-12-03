---
editUrl: false
next: false
prev: false
title: "ChangeIdSchema"
---

> `const` **ChangeIdSchema**: `ZodPipe`\<`ZodString`, `ZodTransform`\<[`ChangeId`](/reference/protocol/type-aliases/changeid/), `string`\>\>

Defined in: packages/protocol/src/lib/agent-ids.ts:121

Wire-format Zod parser for [ChangeId](/reference/protocol/variables/changeid/). Rejects empty and
whitespace-only strings like [ChangeId](/reference/protocol/variables/changeid/) does and carries the brand on
its output.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::
