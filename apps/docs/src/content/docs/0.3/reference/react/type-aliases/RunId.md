---
editUrl: false
next: false
prev: false
title: "RunId"
---

> **RunId** = (`value`) => `RunId`

Defined in: packages/protocol/dist/lib/agent-ids.d.ts:10

Brands an existing string as a [RunId](/reference/react/type-aliases/runid/). Smart constructor: the
identifier names both the type and this factory. Run ids are minted by the
host that runs the loop, so this only brands and never generates.

## Parameters

### value

`string`

## Returns

`RunId`

## Throws

Error when `value` is empty or whitespace-only.

## Example

```ts
const runId = RunId(crypto.randomUUID());
```
