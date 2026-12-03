---
editUrl: false
next: false
prev: false
title: "ReferenceResolver"
---

Defined in: packages/client/src/lib/reference-resolver.ts:71

Resolves user- or planner-supplied entity references against a collection.

Created by [createReferenceResolver](/reference/client/functions/createreferenceresolver/).

## Type Parameters

### T

`T`

## Methods

### resolve()

> **resolve**(`reference`): [`ReferenceResolution`](/reference/client/type-aliases/referenceresolution/)\<`T`\>

Defined in: packages/client/src/lib/reference-resolver.ts:78

Resolves `reference` through a deterministic matching ladder:
exact id, case-insensitive id, exact label, exact normalized title,
forward substring, most-specific reverse substring, and multi-word token
match.

#### Parameters

##### reference

`string`

#### Returns

[`ReferenceResolution`](/reference/client/type-aliases/referenceresolution/)\<`T`\>
