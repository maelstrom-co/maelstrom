---
editUrl: false
next: false
prev: false
title: "createReferenceResolver"
---

> **createReferenceResolver**\<`T`\>(`options`): [`ReferenceResolver`](/reference/client/interfaces/referenceresolver/)\<`T`\>

Defined in: packages/client/src/lib/reference-resolver.ts:105

Creates a pure, framework-independent resolver that turns an id, published
label, or spoken/fuzzy title into a single entity, or returns a
planner-actionable failure message listing a bounded set of valid choices.

## Type Parameters

### T

`T`

## Parameters

### options

[`ReferenceResolverOptions`](/reference/client/interfaces/referenceresolveroptions/)\<`T`\>

## Returns

[`ReferenceResolver`](/reference/client/interfaces/referenceresolver/)\<`T`\>

## Example

```ts
const tasks = createReferenceResolver({
  items: () => store.getTasks(),
  id: (task) => task.id,
  title: (task) => task.title,
});

const match = tasks.resolve('launch video');
if (match.kind === 'found') {
  console.log(match.item.id);
} else {
  return err(new Error(match.message));
}
```
