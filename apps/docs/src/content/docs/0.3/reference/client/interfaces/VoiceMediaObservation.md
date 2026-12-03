---
editUrl: false
next: false
prev: false
title: "VoiceMediaObservation"
---

Defined in: packages/client/src/lib/voice-session/voice-observations.ts:18

Media evidence for the current provider generation, never an audible-playback guarantee.

## Properties

### incomingAudio

> `readonly` **incomingAudio**: [`VoiceActivity`](/reference/client/type-aliases/voiceactivity/)

Defined in: packages/client/src/lib/voice-session/voice-observations.ts:24

Evidence that remote audio is arriving, not that a person heard it.

***

### microphone

> `readonly` **microphone**: [`VoiceActivity`](/reference/client/type-aliases/voiceactivity/)

Defined in: packages/client/src/lib/voice-session/voice-observations.ts:20

Whether microphone capture is enabled, not whether the user is speaking.

***

### userSpeech

> `readonly` **userSpeech**: [`VoiceActivity`](/reference/client/type-aliases/voiceactivity/)

Defined in: packages/client/src/lib/voice-session/voice-observations.ts:22

Provider or detector evidence of user speech.
