---
editUrl: false
next: false
prev: false
title: "ReferenceResolverOptions"
---

Defined in: packages/client/src/lib/reference-resolver.ts:10

Configuration for [createReferenceResolver](/reference/client/functions/createreferenceresolver/).

## Type Parameters

### T

`T`

## Properties

### id

> `readonly` **id**: (`item`) => `string`

Defined in: packages/client/src/lib/reference-resolver.ts:17

Extracts the item's stable identifier (for example, `"TL-1"` or a SKU).

#### Parameters

##### item

`T`

#### Returns

`string`

***

### items

> `readonly` **items**: readonly `T`[] \| (() => readonly `T`[])

Defined in: packages/client/src/lib/reference-resolver.ts:15

Items to search, or a zero-argument reader invoked on each
[ReferenceResolver.resolve](/reference/client/interfaces/referenceresolver/#resolve) call so the resolver reads live state.

***

### label?

> `readonly` `optional` **label?**: (`item`) => `string`

Defined in: packages/client/src/lib/reference-resolver.ts:27

Formats an item's published or display label.

Matched on the exact-label rung and used to list valid choices in failure
messages. Defaults to `"<id> <title>"`, falling back to whichever is
non-empty.

#### Parameters

##### item

`T`

#### Returns

`string`

***

### maxChoices?

> `readonly` `optional` **maxChoices?**: `number`

Defined in: packages/client/src/lib/reference-resolver.ts:34

Maximum number of valid choices or ambiguous candidates listed in failure
messages. Any remaining entries are summarized as `"and N more"`.

Defaults to [DEFAULT\_MAX\_REFERENCE\_CHOICES](/reference/client/variables/default_max_reference_choices/).

***

### title

> `readonly` **title**: (`item`) => `string`

Defined in: packages/client/src/lib/reference-resolver.ts:19

Extracts the item's human-facing title or name.

#### Parameters

##### item

`T`

#### Returns

`string`
