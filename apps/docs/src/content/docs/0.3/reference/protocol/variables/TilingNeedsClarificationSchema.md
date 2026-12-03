---
editUrl: false
next: false
prev: false
title: "TilingNeedsClarificationSchema"
---

> `const` **TilingNeedsClarificationSchema**: `ZodObject`\<\{ `executionPlan`: `ZodOptional`\<`ZodArray`\<`ZodObject`\<\{ `action`: `ZodPipe`\<`ZodString`, `ZodTransform`\<[`ActionName`](/reference/protocol/type-aliases/actionname/), `string`\>\>; `instanceId`: `ZodPipe`\<`ZodString`, `ZodTransform`\<[`InstanceId`](/reference/protocol/type-aliases/instanceid/), `string`\>\>; `paramsJson`: `ZodOptional`\<`ZodString`\>; \}, `$strip`\>\>\>; `layout`: `ZodOptional`\<`ZodObject`\<\{ `instances`: `ZodArray`\<`ZodObject`\<\{ `instanceId`: `ZodPipe`\<`ZodString`, `ZodTransform`\<[`InstanceId`](/reference/protocol/type-aliases/instanceid/), `string`\>\>; `variant`: `ZodPipe`\<`ZodString`, `ZodTransform`\<[`VariantName`](/reference/protocol/type-aliases/variantname/), `string`\>\>; `vesselId`: `ZodPipe`\<`ZodString`, `ZodTransform`\<[`VesselId`](/reference/protocol/type-aliases/vesselid/), `string`\>\>; \}, `$strip`\>\>; `tree`: `ZodArray`\<`ZodPipe`\<`ZodNullable`\<`ZodString`\>, `ZodTransform`\<`"H"` \| `"V"` \| `` `H:${string}` `` \| `` `V:${string}` `` \| `` `ID:${string}` `` \| `null`, `string` \| `null`\>\>\>; \}, `$strip`\>\>; `options`: `ZodOptional`\<`ZodArray`\<`ZodString`\>\>; `question`: `ZodString`; `type`: `ZodLiteral`\<`"needs_clarification"`\>; `verdicts`: `ZodOptional`\<`ZodArray`\<`ZodDiscriminatedUnion`\<\[`ZodObject`\<\{ `id`: `ZodString`; `status`: `ZodLiteral`\<`"planned"`\>; \}, `$strip`\>, `ZodObject`\<\{ `id`: `ZodString`; `status`: `ZodLiteral`\<`"failed"`\>; \}, `$strip`\>, `ZodObject`\<\{ `id`: `ZodString`; `options`: `ZodOptional`\<`ZodArray`\<`ZodString`\>\>; `question`: `ZodString`; `status`: `ZodLiteral`\<`"needs_clarification"`\>; \}, `$strip`\>\], `"status"`\>\>\>; \}, `$strip`\>

Defined in: packages/protocol/src/lib/needs-clarification.ts:76

Zod parser for a tiling-mode [NeedsClarification](/reference/protocol/interfaces/needsclarification/). Rejects a blank
`question`, any blank or non-string entry in `options`, a grid `layout`,
an execution plan longer than a plan result allows, and a malformed
verdict in `verdicts`.
