---
editUrl: false
next: false
prev: false
title: "FadingVoiceCaption"
---

Defined in: packages/react-realtime/src/lib/voice-captions.ts:20

Latest caption for one role, ready to render.

## Properties

### faded

> `readonly` **faded**: `boolean`

Defined in: packages/react-realtime/src/lib/voice-captions.ts:27

True once `fadeDelayMs` passed with no new fragment for this caption. A new
fragment, a revised text, or a new caption identity resets it to false.

***

### text

> `readonly` **text**: `string`

Defined in: packages/react-realtime/src/lib/voice-captions.ts:22

Caption text exactly as the observation store grouped it; may be blank.
