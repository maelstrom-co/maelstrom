---
editUrl: false
next: false
prev: false
title: "TilingResponseWithoutReplySchema"
---

> `const` **TilingResponseWithoutReplySchema**: `ZodObject`\<\{ `executionPlan`: `ZodArray`\<`ZodObject`\<\{ `action`: `ZodPipe`\<`ZodString`, `ZodTransform`\<[`ActionName`](/reference/protocol/type-aliases/actionname/), `string`\>\>; `instanceId`: `ZodPipe`\<`ZodString`, `ZodTransform`\<[`InstanceId`](/reference/protocol/type-aliases/instanceid/), `string`\>\>; `paramsJson`: `ZodOptional`\<`ZodString`\>; \}, `$strip`\>\>; `layout`: `ZodObject`\<\{ `instances`: `ZodArray`\<`ZodObject`\<\{ `instanceId`: `ZodPipe`\<`ZodString`, `ZodTransform`\<[`InstanceId`](/reference/protocol/type-aliases/instanceid/), `string`\>\>; `variant`: `ZodPipe`\<`ZodString`, `ZodTransform`\<[`VariantName`](/reference/protocol/type-aliases/variantname/), `string`\>\>; `vesselId`: `ZodPipe`\<`ZodString`, `ZodTransform`\<[`VesselId`](/reference/protocol/type-aliases/vesselid/), `string`\>\>; \}, `$strip`\>\>; `tree`: `ZodArray`\<`ZodPipe`\<`ZodNullable`\<`ZodString`\>, `ZodTransform`\<`"H"` \| `"V"` \| `` `H:${string}` `` \| `` `V:${string}` `` \| `` `ID:${string}` `` \| `null`, `string` \| `null`\>\>\>; \}, `$strip`\>; `rationale`: `ZodString`; `type`: `ZodLiteral`\<`"plan"`\>; `userMessage`: `ZodOptional`\<`ZodString`\>; `verdicts`: `ZodOptional`\<`ZodArray`\<`ZodDiscriminatedUnion`\<\[`ZodObject`\<\{ `id`: `ZodString`; `status`: `ZodLiteral`\<`"planned"`\>; \}, `$strip`\>, `ZodObject`\<\{ `id`: `ZodString`; `status`: `ZodLiteral`\<`"failed"`\>; \}, `$strip`\>, `ZodObject`\<\{ `id`: `ZodString`; `options`: `ZodOptional`\<`ZodArray`\<`ZodString`\>\>; `question`: `ZodString`; `status`: `ZodLiteral`\<`"needs_clarification"`\>; \}, `$strip`\>\], `"status"`\>\>\>; \}, `$strip`\>

Defined in: packages/protocol/src/lib/request.ts:393

[TilingResponseSchema](/reference/protocol/variables/tilingresponseschema/) with an optional `userMessage` and optional
[PlannerReasonVerdict](/reference/protocol/type-aliases/plannerreasonverdict/) `verdicts`, for a request that set
[ChartRequest.skipReply](/reference/protocol/interfaces/chartrequest/#skipreply). Every other field, `type` included, keeps
the strict schema's rules.
