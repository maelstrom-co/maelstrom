---
editUrl: false
next: false
prev: false
title: "GridNeedsClarificationSchema"
---

> `const` **GridNeedsClarificationSchema**: `ZodObject`\<\{ `executionPlan`: `ZodOptional`\<`ZodArray`\<`ZodObject`\<\{ `action`: `ZodPipe`\<`ZodString`, `ZodTransform`\<[`ActionName`](/reference/protocol/type-aliases/actionname/), `string`\>\>; `instanceId`: `ZodPipe`\<`ZodString`, `ZodTransform`\<[`InstanceId`](/reference/protocol/type-aliases/instanceid/), `string`\>\>; `paramsJson`: `ZodOptional`\<`ZodString`\>; \}, `$strip`\>\>\>; `layout`: `ZodOptional`\<`ZodObject`\<\{ `positions`: `ZodArray`\<`ZodObject`\<\{ `instanceId`: `ZodPipe`\<`ZodString`, `ZodTransform`\<[`InstanceId`](/reference/protocol/type-aliases/instanceid/), `string`\>\>; `position`: `ZodObject`\<\{ `column`: `ZodNumber`; `row`: `ZodNumber`; \}, `$strip`\>; `size`: `ZodObject`\<\{ `height`: `ZodNumber`; `width`: `ZodNumber`; \}, `$strip`\>; \}, `$strip`\>\>; \}, `$strip`\>\>; `options`: `ZodOptional`\<`ZodArray`\<`ZodString`\>\>; `question`: `ZodString`; `type`: `ZodLiteral`\<`"needs_clarification"`\>; `verdicts`: `ZodOptional`\<`ZodArray`\<`ZodDiscriminatedUnion`\<\[`ZodObject`\<\{ `id`: `ZodString`; `status`: `ZodLiteral`\<`"planned"`\>; \}, `$strip`\>, `ZodObject`\<\{ `id`: `ZodString`; `status`: `ZodLiteral`\<`"failed"`\>; \}, `$strip`\>, `ZodObject`\<\{ `id`: `ZodString`; `options`: `ZodOptional`\<`ZodArray`\<`ZodString`\>\>; `question`: `ZodString`; `status`: `ZodLiteral`\<`"needs_clarification"`\>; \}, `$strip`\>\], `"status"`\>\>\>; \}, `$strip`\>

Defined in: packages/protocol/src/lib/needs-clarification.ts:67

Zod parser for a grid-mode [NeedsClarification](/reference/protocol/interfaces/needsclarification/). Rejects a blank
`question`, any blank or non-string entry in `options`, a tiling `layout`,
an execution plan longer than a plan result allows, and a malformed
verdict in `verdicts`.
