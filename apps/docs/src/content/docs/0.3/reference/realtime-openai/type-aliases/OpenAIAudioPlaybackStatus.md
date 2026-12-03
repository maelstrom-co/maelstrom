---
editUrl: false
next: false
prev: false
title: "OpenAIAudioPlaybackStatus"
---

> **OpenAIAudioPlaybackStatus** = `"unavailable"` \| `"ready"` \| `"playing"` \| `"blocked"`

Defined in: packages/realtime-openai/src/remote-audio-playback.ts:9

Last remote HTML audio playback attempt for the current attached stream.
`unavailable` has no stream; `ready` has an unconfirmed stream; `blocked`
records an autoplay-policy refusal. `playing` records browser acceptance of
`play()`, not audible output, received frames, or continuous playback.
