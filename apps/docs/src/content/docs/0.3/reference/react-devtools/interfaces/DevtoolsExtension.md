---
editUrl: false
next: false
prev: false
title: "DevtoolsExtension"
---

Defined in: packages/react-devtools/src/production.ts:12

React fields added by the diagnostic extension.

## Properties

### Devtools

> `readonly` **Devtools**: `ComponentType`

Defined in: packages/react-devtools/src/production.ts:14

Mount near the configured Providers. Retained evidence stays accessible without an active Provider.

***

### disposeDevtools

> `readonly` **disposeDevtools**: () => `void`

Defined in: packages/react-devtools/src/production.ts:21

Permanently unmounts this factory's panels and releases its diagnostic observers and collector.
A disposed factory cannot resume diagnostics.
Caller-supplied capture stores keep their recording and content; owned stores are stopped and cleared.
Repeated calls are inert.

#### Returns

`void`
