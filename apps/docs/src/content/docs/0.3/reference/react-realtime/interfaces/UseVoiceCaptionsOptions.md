---
editUrl: false
next: false
prev: false
title: "UseVoiceCaptionsOptions"
---

Defined in: packages/react-realtime/src/lib/voice-captions.ts:10

Options for `useVoiceCaptions()`.

## Properties

### fadeDelayMs

> `readonly` **fadeDelayMs**: `number`

Defined in: packages/react-realtime/src/lib/voice-captions.ts:16

Milliseconds a caption stays fully visible after its last new fragment
before it reports `faded`. Streaming and final captions fade alike, so a
provider that never finalizes still clears its stale line.
