# Maelstrom Demo

The Maelstrom demo is a day-planner UI whose Chart is arranged by an LLM. This walkthrough starts the typed demo from a cold clone. Voice is optional and uses the same Engine path after it turns speech into an intent.

<!-- screenshot: busy board mid-rearrange, orb active -->

## Prerequisites

Before starting, install or confirm the following:

- Git
- the current stable version of Bun
- Node.js 24, as specified by the repository's `.nvmrc` and CI configuration
- free local ports 3000 and 3001
- outbound network access to OpenAI; weather and map data also use optional external services
- an OpenAI API key for the baseline typed flow, supplied through `.env` or the browser prompt

The baseline does not require microphone permission, a LiveKit server, Deepgram, or Cartesia.

## Start the typed demo

Clone the repository from its public Git URL, then change into the clone directory:

```bash
git clone https://github.com/maelstrom-co/maelstrom
cd maelstrom
```

The clone directory is the repository root. Every remaining command in this walkthrough runs there.

From the repository root, install the workspace dependencies:

```bash
bun install
```

From the repository root, create your local environment file:

```bash
cp .env.example .env
```

Choose where the demo keeps your OpenAI key:

- Set `OPENAI_API_KEY` in `.env` to keep the key on the local server. Text planning works immediately. For voice, either select OpenAI Realtime or enable [authenticated local GPT-Live](#optional-gpt-live-with-a-local-server-key); setting the key alone does not enable the default Live exchange.
- Leave `OPENAI_API_KEY` empty to enter the key in the browser drawer. The key stays in memory until you reload or close the page. Voice calls OpenAI directly, while the local WebSocket server keeps the key and its text-planning Engine in memory for that connection.

```dotenv
# Optional. Leave empty to use the browser key drawer.
OPENAI_API_KEY=<redacted>
# Optional; defaults to gpt-6-luna.
ENGINE_MODEL=
```

The UI shows a compact disclosure next to the voice orb: “AI-generated voice”. GPT-Live generates its introduction in the live session. OpenAI Realtime uses separate fixed-greeting TTS. Browser-key voice calls OpenAI directly; the key never touches browser storage, but is supplied separately to the Engine for planning.

The repository ignores `.env`. Never commit it or paste its contents into logs, issues, or other shared material. Keep examples empty or redacted as shown above.

From the repository root, start both baseline processes with the canonical command:

```bash
bunx nx dev demo
```

The command builds the required workspace packages, then starts the Bun Engine host and Vite browser app.

The local Bun server and the hosted Cloudflare Worker accept incoming WebSocket
messages up to 1,048,576 bytes each, inclusive. They close with code `1009` if a
message exceeds the limit. They count UTF-8 bytes for text and measure binary
messages before decoding. The limit also applies to legacy Chart requests with
large Vessel props, native agent messages, hello messages, and heartbeats.

Binary input within the limit keeps its existing behavior: the Bun server can
read UTF-8 JSON from a Buffer, and the Worker handles binary as non-JSON input.
This limit applies to the demo hosts only.

The optional OpenAI Realtime mint route (`src/routes/api/realtime-token.ts`) is
development-only, for the same reason the LiveKit one below is: it does not
authenticate the caller, and it forwards the request body to the minter, so the
caller chooses the model. Replace it with the server-owned route from the
[OpenAI Realtime guide](https://docs.maelstrom-ai.co/guides/voice/openai-realtime/)
before any deployment. The fixed greeting TTS route
(`src/routes/api/demo-greeting-tts.ts`) is likewise development-only and must not
be treated as production abuse protection.

The Realtime greeting route accepts only a bodyless same-origin POST with a fixed payload. It uses a process-local WAV cache and allows at most three upstream attempts per 60-second window; a validated cached response resets the budget. This is not production distributed abuse protection.

**OpenAI Realtime greeting TTS troubleshooting.** If the caption appears but there is no audio,
confirm the browser allowed microphone/autoplay after clicking the voice orb, check that
`POST /api/demo-greeting-tts` returned `audio/wav`, and verify `OPENAI_API_KEY`
can call `/v1/audio/speech`. A second greeting after reconnect within the same
session is a bug; a second upstream OpenAI TTS call after a successful cache fill
in the same server process is also unexpected.

The `nx` commands in this README run from the repository root. Commands shown
as `bun run ...` under the LiveKit section run from `apps/demo/`.

The terminal is ready when the Vite output shows `http://localhost:3000` and the Engine host output shows `ws://localhost:3001/ws`. Neither process should exit.

## ElevenLabs conversation and standalone speech

ElevenLabs is available on secure HTTPS origins, including local, preview, and public builds. In development, HTTP is allowed only on `localhost`, `127.0.0.1`, or `[::1]`. This application availability check is not an authentication boundary. A single Voice menu keeps GPT-Live as the fresh-visit default alongside OpenAI Realtime and the other existing providers.

Standalone speech needs only a visitor-owned ElevenLabs key and voice ID. It does not need an OpenAI planning key and never provisions an agent or tools. Save those values, then explicitly open speech and press **Speak**. The chosen model is explicit (`eleven_v4` or `eleven_v4_turbo`); synthesis sends complete text directly to ElevenLabs over its fixed secure endpoint. The transport requests `pcm_24000` and only regards `is_final: true` as completion. Stop ends local playback and attempts to close the owned connection; it cannot promise provider cancellation or billing reversal.

Conversation setup separately requires an OpenAI key for Engine planning, an ElevenLabs key, and voice ID. Explicit **Save** directly provisions or verifies a durable authenticated ElevenLabs agent and its three Maelstrom client tools; this can incur charges and requires agent/tool read and write access. Save does not select a provider, start a conversation, or request microphone access. After setup, explicitly select ElevenLabs in the Voice menu and explicitly start voice. Spoken and typed intent use the same OpenAI planning submission path. GPT-Live remains the fresh-visit default; ElevenLabs never connects automatically, falls back, or replays an uncertain mutation.

ElevenLabs and OpenAI visitor keys remain only in browser memory and disappear on reload. ElevenLabs keys go directly from the browser to `api.elevenlabs.io`: never to a Maelstrom server, proxy, browser storage, logs, or URLs. The agent's dedicated configuration is reused only after complete ownership and configuration readback; incomplete or ambiguous vendor state fails closed. An explicit cleanup action can delete only an unchanged agent created by this page session with its matching in-memory receipt. The agent's three tools remain in the ElevenLabs account. Discovered agents without a current receipt must be managed in the vendor dashboard. Preview and production origins have separate browser locks and pending markers; avoid simultaneous provisioning against the same ElevenLabs account from different origins. Do not speak or submit sensitive information.

### Hosted/manual acceptance checklist

Run this checklist on each hosted target: `/`, `/shop`, `/tasks`, and `/talking-points`, on both a preview and the public build. Offline tests do not establish CORS, vendor permissions, microphone readiness, or audible output. The deployer performs live verification; this change does not deploy or make paid calls.

- Confirm the one Voice menu initially shows GPT-Live and retains the other configured providers.
- Save a speech-only ElevenLabs key and voice ID; verify no OpenAI key is requested and no agent/tool is created. Explicitly open speech and press Speak. Confirm audible output, then Stop.
- Save conversation credentials; acknowledge that this creates durable agent/tool resources. Verify an existing matching agent is reused by full readback. Confirm Save neither selects ElevenLabs nor opens the microphone. Explicitly select ElevenLabs, then explicitly Start.
- Verify a spoken request reaches OpenAI planning and has the same settled result behavior as typed submission. Check Shop's `sendAgentMessage` and Talking Points' existing Realtime preparation/live-take distinction remain intact.
- Verify key removal/replacement, route navigation, and cleanup do not delete unowned or changed agents. Reload and confirm visitor keys and cleanup receipt are gone; do not retry an uncertain vendor mutation automatically.
- Inspect browser/server/network diagnostics to ensure the ElevenLabs key is sent only to ElevenLabs and never appears in URLs, logs, storage, or Maelstrom requests. Check provider CORS, permissions, voice entitlement, microphone use, and real-device audio.

No credentials, live verification, paid calls, deployment, or commits are part of offline implementation. Tests are implementation evidence only, not hosted acceptance certification.

## Optional: GPT-Live with a local server key

Fresh visits select **GPT-Live** by default. You can change the voice provider
in the selector before starting voice.
When you enter an OpenAI key in the browser drawer, Live exchanges the session
directly with OpenAI. The Engine still receives that key separately for planning.

To use a server-held OpenAI key for Live instead, configure the repository's
ignored `.env` file:

```dotenv
OPENAI_API_KEY=<redacted>
DEMO_LOCAL_SERVER_KEY=1
DEMO_LOCAL_PASSWORD=<a-separate-unique-password-of-at-least-24-characters>
```

Restart `bunx nx dev demo`, open `http://127.0.0.1:3000`, and sign in to the
browser's HTTP authentication prompt. Use `maelstrom` as the username and
`DEMO_LOCAL_PASSWORD` as the password. This password is separate from the OpenAI
key. Select **GPT-Live** and start voice. A successful exchange returns HTTP 201
from `/api/live-session`.

This mode serves the Live exchange only through the authenticated Vite development
middleware. It checks the listener and connection addresses and refuses a
non-loopback bind. HTTP authentication also prevents a local forwarding proxy
from granting access through forged request headers alone. The standalone Start
handler and hosted mode reject this server-key route. An authenticated remote
Start deployment needs its own host integration; forwarding the development
server is not that integration.

If local mode is disabled, the password is missing, or authentication fails,
repair the configuration before reconnecting. Live does not automatically start
another paid session.

## Optional: OpenAI realtime voice

OpenAI realtime voice is optional. The typed baseline works without voice and does not request microphone permission unless you use the voice orb.

To enable this track, add the following to `.env` from the repository root:

```dotenv
OPENAI_API_KEY=<redacted>
# Select Realtime on fresh visits instead of the GPT-Live default.
VITE_VOICE_PROVIDER=realtime
# Optional model override; omit it to use gpt-realtime-2.1.
OPENAI_REALTIME_MODEL=
```

Keep the API key only in the ignored `.env` file. The demo's server-side minter uses it to create a short-lived browser credential; do not expose the API key in browser code or shared output.

Start the demo with the baseline command above. Confirm that the selector shows
**OpenAI Realtime**, then use the voice orb and allow microphone access. You can
also select **OpenAI Realtime** manually instead of setting `VITE_VOICE_PROVIDER`.
This Realtime setup does not enable the authenticated local GPT-Live exchange;
follow [the local GPT-Live setup](#optional-gpt-live-with-a-local-server-key) to use
that provider with a server-held key.

## Optional: LiveKit cascade voice

The LiveKit cascade is also optional. It requires a local LiveKit server plus real Deepgram and Cartesia credentials.

1. Install and run a LiveKit server in development mode:

   ```bash
   brew install livekit   # or download a release: https://github.com/livekit/livekit/releases
   livekit-server --dev
   ```

   The development server's local-only `devkey` and `secret` credentials match the `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, and `LIVEKIT_URL` defaults in `.env.example`.

2. In the repository root's ignored `.env`, set these optional voice-provider credentials:

   ```dotenv
   DEEPGRAM_API_KEY=<redacted>
   CARTESIA_API_KEY=<redacted>
   LIVEKIT_API_KEY=devkey
   LIVEKIT_API_SECRET=secret
   LIVEKIT_URL=ws://localhost:7880
   ```

3. From the repository root, start the LiveKit variant:

   ```bash
   bunx nx dev-livekit demo
   ```

   Run this variant through Nx so its build dependencies run first. It starts the Bun Engine host, the LiveKit voice-agent worker, and Vite in `livekit` mode.

   The build dependencies also run `maelstrom-vad-assets` from
   `@maelstrom-co/realtime-vad`. This installs the package-matched VAD and ONNX
   Runtime assets into the ignored `public/vad-web/` directory before Vite
   starts. The default `/vad-web/` URL does not create these assets at runtime.

## Things to type or say

- "Clear all this — just show me today"
- "What's my morning look like? I need to be at the design review by 10"
- "Actually skip the gym, add coffee with Sam at 9"
- "Start a journal entry about today's plan and jot down the key points"

## Pet shop page

`/shop` is a separate demo page with its own shell. It runs its own Maelstrom instance with only the four pet shop Vessels: `orders`, `catalog`, `cart` and `checkout`. Neither the Engine nor the voice model sees the day-planner Vessels there, and the home page never sees the shop ones.

The page starts with past orders beside an empty cart. Drive it by hand, by typed intent or by voice. Typed and spoken intents go through the Engine, which brings in the catalog or checkout when you ask. By hand, open a product in the catalog and choose **Add to cart**, then choose **Place order** in checkout. Orders, products and the customer are fixtures, and nothing is charged.

With the dev server from `bunx nx dev demo` running, open `http://localhost:3000/shop`. The key drawer works as on the home page. Tap the orb in the bottom-right corner to talk. The header has a voice picker for GPT-Live and OpenAI Realtime, described below. LiveKit is not offered there, so a LiveKit selection starts the page on GPT-Live. The page has no spoken greeting.

Things to type or say there:

- "Show the catalog"
- "Reorder my dog food but with less fat"
- "Check out"

### Live agent check

`bunx nx run @maelstrom-co/demo:agent-live-e2e` drives `/shop` against a real model and checks the agent route on the wire: typing "show my last order" must reach the demo agent, call its `latest_order` tool and open order `ORD-10455`. It starts the local ws-server with the demo agent on port 4391 and the Vite dev client on port 4390, so both ports must be free. It reads `OPENAI_API_KEY` from the shell, or from the repo-root `.env` when the shell does not set it. Without a key the spec reports skipped and starts no server. The check calls OpenAI and costs real tokens, so it is not part of the default e2e or CI.

## How voice works

Voice has three provider choices across two pipeline kinds: speech-native Live/Realtime and the LiveKit STT/TTS cascade.

| Provider        | Initial selection                                                            | Credential custody                                                                                                       | First endpoint and model to inspect                                                                                 |
| --------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| GPT-Live        | Default on fresh visits                                                      | Browser-supplied key goes directly to OpenAI for voice; server-held key requires authenticated, loopback-only local mode | Browser: `/v1/live/sessions`; local server: `/api/live-session`; `gpt-live-1.1` with `gpt-6-luna` Responses backend |
| OpenAI Realtime | `VITE_VOICE_PROVIDER=realtime`, or select it manually                        | Local server mints a short-lived credential; browser-key mode mints directly with OpenAI                                 | Local: `/api/realtime-token`; browser: `/v1/realtime/client_secrets`; default `gpt-realtime-2.1`                    |
| LiveKit cascade | `dev-livekit` sets `VITE_VOICE_PROVIDER=livekit`; unavailable in hosted mode | Server signs room grants; LiveKit, Deepgram, and Cartesia keys stay in the server/worker                                 | Demo `getLivekitToken` server function and LiveKit room connection; Deepgram `nova-3`, Cartesia `sonic-3`           |

Browser-key mode also supplies the key separately to the Engine for planning. Never expose an application-owned provider key in a browser build.

Every provider reaches the same plain-text `submit_intent` intent path. Accepted voice and typed requests share the client's bounded FIFO. The Engine plans against the app snapshot captured at dispatch, never the voice model's beliefs. Successful tool results wait for layout and Action settlement. Interrupting audio does not cancel submitted UI work; disconnect retires only that voice connection's pending requests. See [`docs/realtime-voice-architecture.md`](../../docs/realtime-voice-architecture.md).

The local Realtime and LiveKit mint routes are development-only, not production authentication boundaries. The Live exchange has a separate authenticated local-only mode. For deployment, use the provider guides and enforce host authentication, authorization, configuration policy, HTTPS, and rate limits.

## Debug overlays

Append `?debug` to the URL, for example `http://localhost:3000/?debug`, to show the grid and tiling overlay plus Instance ID and size labels for every Vessel. The overlay is off by default.

## Inspect the demo with devtools

The [DevTools guide](https://docs.maelstrom-ai.co/guides/devtools/) explains
installation in other applications, the inspection views, and recording controls.

The floating Maelstrom button is available in development, preview, and production.
The demo explicitly imports the packages' `/production` entrypoints.
Other applications keep the development-only default unless they choose this opt-in.

Open Requests to inspect grouped requests and their observed stages. All events
shows lower-level metadata. Inspector shows a schematic Chart, Instance details,
and registered Actions. Connections shows Engine and optional voice evidence.
The App instance selector filters client lifetimes; it does not select a voice provider.

In Recordings, choose a recording scope, then Start recording before reproducing
a problem. Stop retains the evidence. Inspect recording opens readable views;
Export JSON saves it. Open recording loads a saved file without executing commands.
Recording scope stays fixed even when the inspection filter changes.
Recordings stay in memory until Clear recording or page reload. Production Engine forwarding
remains disabled; browser diagnostics and capture remain available.

**Recording tip:** macOS's Reduce Motion setting (System Settings → Accessibility → Display) disables the demo's choreography through `prefers-reduced-motion`.

The Telemetry tab shows local delivery counters from the demo's browser clients.
Submit a typed or voice-driven request, then check Accepted and Exporter
acknowledged. The demo writes safe operational batches to the browser console
under `demo.telemetry.batch`; enable verbose console messages to inspect them.
Acknowledged means that this local console sink consumed the batch. The demo
does not send these records to a remote telemetry service.

Counters span Provider remounts within the page and reset on reload. Provider
unmount releases its observation; hot replacement releases all attachments,
drains and flushes accepted facts, then disposes the old telemetry instance.
Server rendering creates no active telemetry. Engine and voice-provider-only
facts are not attached to this browser reader. Recordings remain separate.

## Troubleshooting and shutdown

- **The browser shows `connected`, but an intent returns an Engine error:** confirm that `.env` contains a valid `OPENAI_API_KEY`. The WebSocket connection can succeed even when the OpenAI credential required to process requests is missing.
- **Port 3000 or 3001 is occupied:** stop the process using that port, then run the canonical startup command again. Do not work around the conflict by changing the documented ports or command.
- **Weather shows fixture data:** the demo could not reach Open-Meteo, so it silently uses canned values.
- **Map tiles are blank:** confirm network access to `tiles.openfreemap.org`.
- **GPT-Live cannot start:** check the selected provider and key mode. Browser-key mode needs Live and Responses model access. Server-key mode also requires the local opt-in, password, and loopback authentication above; inspect `/api/live-session` before explicitly reconnecting. No automatic paid-session retry occurs.
- **OpenAI Realtime cannot start:** confirm the selector shows Realtime, inspect `/api/realtime-token` in server-key mode or `/v1/realtime/client_secrets` in browser-key mode, and check model access and microphone permission.
- **LiveKit reports missing environment variables:** provide the optional `DEEPGRAM_API_KEY`, `CARTESIA_API_KEY`, and LiveKit settings described above.
- **LiveKit reports `ECONNREFUSED ws://localhost:7880`:** start `livekit-server --dev` before starting the LiveKit variant.
- **A LiveKit token configuration fails:** `LIVEKIT_TOKEN_TTL` must be a bare number of seconds or an integer followed by `s`, `m`, `h`, or `d`; its default is `15m`.
- **The LiveKit agent rejects its drain timeout:** `MAELSTROM_STT_DRAIN_TIMEOUT_MS` defaults to `5000` when unset or empty. It must be finite, positive, and no greater than `60000`. It bounds Deepgram stream draining after `endInput()` and derives the successor's pending-audio budget; it is not an empty-turn flush fallback.

Press `Ctrl-C` once in the startup terminal to stop both baseline processes. Delete `.env` afterward only if you also want to remove the local credentials; otherwise keep the ignored file for the next run.

## Further reading

- [OpenAI Live setup and recovery](https://docs.maelstrom-ai.co/guides/voice/live-opening-recovery/) — browser/server exchange, generated opening, and explicit reconnect
- [OpenAI Realtime guide](https://docs.maelstrom-ai.co/guides/voice/openai-realtime/) — ephemeral credentials and fixed greetings
- [`CONTRIBUTING.md`](../../CONTRIBUTING.md) — private packages and preview releases
- [`infra/platform/README.md`](../../infra/platform/README.md) — Alchemy deployment and state ownership
- [LiveKit cascade guide](https://docs.maelstrom-ai.co/guides/voice/livekit-cascade/) — browser integration first, then the production token and worker checkpoint
- [`packages/realtime-livekit-agent/README.md`](../../packages/realtime-livekit-agent/README.md) — voice agent worker internals
- [`packages/realtime-livekit/README.md`](../../packages/realtime-livekit/README.md) — adapter VAD configuration and asset deployment
- [`packages/react-realtime/README.md`](../../packages/react-realtime/README.md) — `useVoice()` turn-mode state
- [`docs/realtime-voice-architecture.md`](../../docs/realtime-voice-architecture.md) — realtime voice architecture
