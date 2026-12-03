---
editUrl: false
next: false
prev: false
title: "GridResponseSchema"
---

> `const` **GridResponseSchema**: `ZodObject`\<\{ `executionPlan`: `ZodArray`\<`ZodObject`\<\{ `action`: `ZodPipe`\<`ZodString`, `ZodTransform`\<[`ActionName`](/reference/protocol/type-aliases/actionname/), `string`\>\>; `instanceId`: `ZodPipe`\<`ZodString`, `ZodTransform`\<[`InstanceId`](/reference/protocol/type-aliases/instanceid/), `string`\>\>; `paramsJson`: `ZodOptional`\<`ZodString`\>; \}, `$strip`\>\>; `layout`: `ZodObject`\<\{ `positions`: `ZodArray`\<`ZodObject`\<\{ `instanceId`: `ZodPipe`\<`ZodString`, `ZodTransform`\<[`InstanceId`](/reference/protocol/type-aliases/instanceid/), `string`\>\>; `position`: `ZodObject`\<\{ `column`: `ZodNumber`; `row`: `ZodNumber`; \}, `$strip`\>; `size`: `ZodObject`\<\{ `height`: `ZodNumber`; `width`: `ZodNumber`; \}, `$strip`\>; \}, `$strip`\>\>; \}, `$strip`\>; `rationale`: `ZodString`; `type`: `ZodLiteral`\<`"plan"`\>; `userMessage`: `ZodString`; \}, `$strip`\>

Defined in: packages/protocol/src/lib/request.ts:264

Zod parser for a grid-mode plan result: [GridModelOutputSchema](/reference/protocol/variables/gridmodeloutputschema/) plus
the required `type: 'plan'` discriminant. Use it to validate a result a
Planner returns, never as an LLM structured-output schema.
