---
editUrl: false
next: false
prev: false
title: "PlannerReasonVerdictSchema"
---

> `const` **PlannerReasonVerdictSchema**: `ZodDiscriminatedUnion`\<\[`ZodObject`\<\{ `id`: `ZodString`; `status`: `ZodLiteral`\<`"planned"`\>; \}, `$strip`\>, `ZodObject`\<\{ `id`: `ZodString`; `status`: `ZodLiteral`\<`"failed"`\>; \}, `$strip`\>, `ZodObject`\<\{ `id`: `ZodString`; `options`: `ZodOptional`\<`ZodArray`\<`ZodString`\>\>; `question`: `ZodString`; `status`: `ZodLiteral`\<`"needs_clarification"`\>; \}, `$strip`\>\], `"status"`\>

Defined in: packages/protocol/src/lib/request.ts:347

Zod parser for a [PlannerReasonVerdict](/reference/protocol/type-aliases/plannerreasonverdict/). Rejects a blank `id`, any
status outside `planned`, `needs_clarification` and `failed`, and a
`needs_clarification` verdict whose `question` is missing or blank or whose
`options` hold a blank entry.
