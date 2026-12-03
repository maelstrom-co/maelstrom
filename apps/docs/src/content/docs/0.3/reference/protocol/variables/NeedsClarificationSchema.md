---
editUrl: false
next: false
prev: false
title: "NeedsClarificationSchema"
---

> `const` **NeedsClarificationSchema**: `ZodObject`\<\{ `executionPlan`: `ZodOptional`\<`ZodArray`\<`ZodObject`\<\{ `action`: `ZodPipe`\<`ZodString`, `ZodTransform`\<[`ActionName`](/reference/protocol/type-aliases/actionname/), `string`\>\>; `instanceId`: `ZodPipe`\<`ZodString`, `ZodTransform`\<[`InstanceId`](/reference/protocol/type-aliases/instanceid/), `string`\>\>; `paramsJson`: `ZodOptional`\<`ZodString`\>; \}, `$strip`\>\>\>; `layout`: `ZodOptional`\<`ZodUnion`\<readonly \[`ZodObject`\<\{ `positions`: `ZodArray`\<`ZodObject`\<\{ `instanceId`: `ZodPipe`\<..., ...\>; `position`: `ZodObject`\<..., ...\>; `size`: `ZodObject`\<..., ...\>; \}, `$strip`\>\>; \}, `$strip`\>, `ZodObject`\<\{ `instances`: `ZodArray`\<`ZodObject`\<\{ `instanceId`: `ZodPipe`\<..., ...\>; `variant`: `ZodPipe`\<..., ...\>; `vesselId`: `ZodPipe`\<..., ...\>; \}, `$strip`\>\>; `tree`: `ZodArray`\<`ZodPipe`\<`ZodNullable`\<`ZodString`\>, `ZodTransform`\<... \| ... \| ... \| ... \| ... \| ..., ... \| ...\>\>\>; \}, `$strip`\>\]\>\>; `options`: `ZodOptional`\<`ZodArray`\<`ZodString`\>\>; `question`: `ZodString`; `type`: `ZodLiteral`\<`"needs_clarification"`\>; `verdicts`: `ZodOptional`\<`ZodArray`\<`ZodDiscriminatedUnion`\<\[`ZodObject`\<\{ `id`: `ZodString`; `status`: `ZodLiteral`\<`"planned"`\>; \}, `$strip`\>, `ZodObject`\<\{ `id`: `ZodString`; `status`: `ZodLiteral`\<`"failed"`\>; \}, `$strip`\>, `ZodObject`\<\{ `id`: `ZodString`; `options`: `ZodOptional`\<`ZodArray`\<`ZodString`\>\>; `question`: `ZodString`; `status`: `ZodLiteral`\<`"needs_clarification"`\>; \}, `$strip`\>\], `"status"`\>\>\>; \}, `$strip`\>

Defined in: packages/protocol/src/lib/needs-clarification.ts:85

Zod parser for a [NeedsClarification](/reference/protocol/interfaces/needsclarification/) of either layout mode. Prefer
[GridNeedsClarificationSchema](/reference/protocol/variables/gridneedsclarificationschema/) or
[TilingNeedsClarificationSchema](/reference/protocol/variables/tilingneedsclarificationschema/) when the request's mode is known,
since this parser cannot reject a `layout` that disagrees with it.
