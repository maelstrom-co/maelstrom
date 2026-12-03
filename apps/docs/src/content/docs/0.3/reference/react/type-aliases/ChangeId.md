---
editUrl: false
next: false
prev: false
title: "ChangeId"
---

> **ChangeId** = (`value`) => `ChangeId`

Defined in: packages/protocol/dist/lib/agent-ids.d.ts:69

Brands an existing string as a [ChangeId](/reference/react/type-aliases/changeid/). Smart constructor: the
identifier names both the type and this factory. Change ids are minted by
the host that emits the UI change, so this only brands and never generates.

## Parameters

### value

`string`

## Returns

`ChangeId`

## Throws

Error when `value` is empty or whitespace-only.

## Example

```ts
const changeId = ChangeId(crypto.randomUUID());
```
