---
editUrl: false
next: false
prev: false
title: "UpdateReasonSchema"
---

> `const` **UpdateReasonSchema**: `ZodDiscriminatedUnion`\<\[`ZodObject`\<\{ `id`: `ZodOptional`\<`ZodString`\>; `intent`: `ZodString`; `referents`: `ZodOptional`\<`ZodRecord`\<`ZodString`, `ZodType`\<`Mutable`\<[`JsonValue`](/reference/protocol/type-aliases/jsonvalue/)\>, `unknown`, `$ZodTypeInternals`\<`Mutable`\<[`JsonValue`](/reference/protocol/type-aliases/jsonvalue/)\>, `unknown`\>\>\>\>; `type`: `ZodLiteral`\<`"user_intent"`\>; \}, `$strip`\>, `ZodObject`\<\{ `current`: `ZodObject`\<\{ `columns`: `ZodNumber`; `rows`: `ZodNumber`; \}, `$strip`\>; `previous`: `ZodObject`\<\{ `columns`: `ZodNumber`; `rows`: `ZodNumber`; \}, `$strip`\>; `type`: `ZodLiteral`\<`"chart_resize"`\>; \}, `$strip`\>, `ZodObject`\<\{ `changes`: `ZodString`; `instanceId`: `ZodPipe`\<`ZodString`, `ZodTransform`\<[`InstanceId`](/reference/protocol/type-aliases/instanceid/), `string`\>\>; `type`: `ZodLiteral`\<`"vessel_mutation"`\>; \}, `$strip`\>\], `"type"`\>

Defined in: packages/protocol/src/lib/request.ts:121

Wire-format Zod parser for [UpdateReason](/reference/protocol/type-aliases/updatereason/), discriminated on
`type`. Used by [ChartRequestSchema](/reference/protocol/variables/chartrequestschema/) for `context.updateReasons`.
