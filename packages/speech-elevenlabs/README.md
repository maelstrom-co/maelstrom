# @maelstrom-co/speech-elevenlabs

Host-transport streaming speech generation contract for ElevenLabs v4 models. This package does not select or implement a vendor transport; the host supplies one and owns its credentials and request policy.

```ts
import { synthesizeSpeech } from '@maelstrom-co/speech-elevenlabs';

const stream = await synthesizeSpeech({
  text: 'Hello from Maelstrom.',
  model: 'eleven_v4',
  voiceId,
  transport: async (request, emit) => {
    // Send the request through the host-owned transport and emit decoded PCM.
    const audio = await generatePcm(request);
    emit({ type: 'audio', audio });
    emit({ type: 'completed' });
  },
});

console.log(stream.metadata); // 24 kHz, mono, signed 16-bit little-endian PCM
```

A transport must emit `completed` after successful generation. An `error` frame before the first audio or completion frame rejects startup; an error after startup errors the stream. The optional `signal` is forwarded to the transport. Canceling the returned stream stops its reader but does not abort host-side generation.
