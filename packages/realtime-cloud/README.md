# `@maelstrom-co/realtime-cloud`

Cloud session-token voice adapter for `@maelstrom-co/realtime`. The app creates
its normal `CloudConnector`, attaches `new CloudVoiceAdapter(connector)` through
`maelstromRealtime({ createAdapter })`, and explicitly starts the session from a
user gesture with `useVoice().connect()`. The adapter uses the admitted Cloud
socket for activation, history, tools and server-created SDP; it accepts no
provider credential or model configuration.

```ts
const realtime = maelstromRealtime({
  createAdapter: () => new CloudVoiceAdapter(cloudConnector),
});
```

Cloud must implement the additive `runtime.voice.*` wire contract documented in
`docs/realtime-cloud-voice-handoff.md`. Default-on local VAD requires publishing
the matching browser assets under `/vad-web/`; run the package-owned copier at
build time:

```ts
import { copyBrowserVadAssets } from "@maelstrom-co/realtime-vad/assets";
await copyBrowserVadAssets({ outputDir: "public/vad-web" });
```

A VAD startup or runtime failure closes voice safely rather than continuing
without local interruption protection. Set `{ vad: false }` only when local
barge-in detection is intentionally disabled. Cloud still owns semantic turn
endpointing. This adapter does not provide Cloud reservation, revocation,
provider-side cancellation, durable history or an interoperability guarantee
until Cloud conformance is verified.
