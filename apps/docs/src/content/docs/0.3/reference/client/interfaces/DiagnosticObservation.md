---
editUrl: false
next: false
prev: false
title: "DiagnosticObservation"
---

Defined in: packages/client/src/lib/diagnostic-channel.ts:15

Lazy content stays unevaluated unless an observer explicitly records it.

## Properties

### event

> `readonly` **event**: `DiagnosticEvent`

Defined in: packages/client/src/lib/diagnostic-channel.ts:17

Metadata-only event.

***

### readContent?

> `readonly` `optional` **readContent?**: () => `unknown`

Defined in: packages/client/src/lib/diagnostic-channel.ts:19

Returns content only when called by an explicit capture.

#### Returns

`unknown`
