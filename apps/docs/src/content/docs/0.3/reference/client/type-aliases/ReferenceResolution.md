---
editUrl: false
next: false
prev: false
title: "ReferenceResolution"
---

> **ReferenceResolution**\<`T`\> = \{ `item`: `T`; `kind`: `"found"`; \} \| \{ `kind`: `"not_found"`; `message`: `string`; `query`: `string`; \} \| \{ `candidates`: readonly `T`[]; `kind`: `"ambiguous"`; `message`: `string`; `query`: `string`; \}

Defined in: packages/client/src/lib/reference-resolver.ts:40

Outcome of [ReferenceResolver.resolve](/reference/client/interfaces/referenceresolver/#resolve).

## Type Parameters

### T

`T`

## Union Members

### Type Literal

\{ `item`: `T`; `kind`: `"found"`; \}

#### item

> `readonly` **item**: `T`

The resolved item.

#### kind

> `readonly` **kind**: `"found"`

A single item matched the reference.

***

### Type Literal

\{ `kind`: `"not_found"`; `message`: `string`; `query`: `string`; \}

#### kind

> `readonly` **kind**: `"not_found"`

No item matched the reference.

#### message

> `readonly` **message**: `string`

Planner-actionable message naming a bounded list of valid choices.

#### query

> `readonly` **query**: `string`

The trimmed reference that failed to resolve.

***

### Type Literal

\{ `candidates`: readonly `T`[]; `kind`: `"ambiguous"`; `message`: `string`; `query`: `string`; \}

#### candidates

> `readonly` **candidates**: readonly `T`[]

All items that tied at the matching rung, in source order.

#### kind

> `readonly` **kind**: `"ambiguous"`

Multiple items matched at the same resolution rung.

#### message

> `readonly` **message**: `string`

Planner-actionable message listing a bounded list of candidates.

#### query

> `readonly` **query**: `string`

The trimmed reference that matched multiple items.
