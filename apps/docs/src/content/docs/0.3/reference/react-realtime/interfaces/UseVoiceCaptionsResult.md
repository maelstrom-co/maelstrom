---
editUrl: false
next: false
prev: false
title: "UseVoiceCaptionsResult"
---

Defined in: packages/react-realtime/src/lib/voice-captions.ts:31

Return value of `useVoiceCaptions()`.

## Properties

### assistant

> `readonly` **assistant**: [`FadingVoiceCaption`](/reference/react-realtime/interfaces/fadingvoicecaption/) \| `undefined`

Defined in: packages/react-realtime/src/lib/voice-captions.ts:35

Latest assistant caption; undefined while voice is idle or in error, or before any arrives.

***

### user

> `readonly` **user**: [`FadingVoiceCaption`](/reference/react-realtime/interfaces/fadingvoicecaption/) \| `undefined`

Defined in: packages/react-realtime/src/lib/voice-captions.ts:33

Latest user caption; undefined while voice is idle or in error, or before any arrives.
