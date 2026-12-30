# Cloud voice SDK handoff contract

This SDK adds an optional `runtime.voice.*` control/event family to the existing
session-token-authenticated Cloud WebSocket. It does not change Engine envelopes,
Layout, Actions, or `submit_intent`. The Cloud connector dispatches validated
`runtime.voice.*` frames before the existing unknown-runtime rejection and
isolates malformed/stale voice frames from Engine response correlation.

## Wire contract (SDK preview)

All messages are JSON text frames, scoped to the currently admitted
`connectionId` and a fresh opaque `attemptId`. `attemptId`, `requestId`,
`invocationId`, `callId`, `interruptionId`, `speechId` and `outputId` are 1–128
ASCII letters, digits,
`_` or `-`. `connectionId` retains the runtime admission contract: nonblank and
at most 256 UTF-16 code units; the SDK does not narrow Engine admission IDs.
The SDK limits frames to 65,536 UTF-8 bytes, offers/answers to 49,152 UTF-8
bytes (48 KiB), tool arguments and history text to 8,192 UTF-8 bytes, history to
200 entries, and results to 2,048 UTF-8 bytes (2 KiB). Unknown keys and message types are
rejected. At most 256 distinct attempts per connector lifetime and 256 unique
tool invocations per attempt are retained. The next unique tool call ends that voice attempt with
`runtime.voice.closed` reason `failed`; already-seen invocation IDs remain
suppressed. Attempt IDs cannot be reused on one connector. Overlapping
activation is refused. Voice requests are accepted only while the existing
session authorization is active.

Client requests:

- `runtime.voice.activate {connectionId, attemptId}`: explicit user-initiated
  activation request. It carries no settings, provider credential, project
  override or model override.
- `runtime.voice.sdp.offer {connectionId, attemptId, requestId, sdp}`: bounded
  browser-created WebRTC offer. The browser adds its mic track disabled,
  gathers ICE, then offers before waiting for provider readiness. `requestId` is
  SDK-generated; the matching, still-pending server response is
  `runtime.voice.sdp.answer` with `sdp`. Unknown, timed-out, duplicate and
  wrong-attempt answers are not delivered.
- `runtime.voice.interrupt {connectionId, attemptId, interruptionId}`: asks the
  server sideband to cancel current output. The browser does not claim that
  server cancellation or audible silence has completed.
- `runtime.voice.tool_result {connectionId, attemptId, invocationId, result}`:
  reports only `{status, summary}` to the server-owned provider sideband. Status
  is `applied`, `not_submitted`, `unknown`, or `failed`; summary is at most 2 KiB
  UTF-8 bytes. Extra caller object fields are not forwarded.
- `runtime.voice.stop {connectionId, attemptId}`: asks the server to close the
  attempt. Local cleanup does not establish server/provider closure.

Server events:

- `runtime.voice.ready {connectionId, attemptId}`: provider call is ready after Cloud receives and exchanges the browser offer. It is not a reservation/activation acknowledgment; send `sdp.answer` before this event.
- `runtime.voice.sdp.answer {connectionId, attemptId, requestId, sdp}`.
- `runtime.voice.tool_call {connectionId, attemptId, invocationId, callId,
name: "submit_intent", argumentsJson}`. This is the only supported browser
  tool invocation. The sideband must deduplicate invocation IDs before
  forwarding; the browser must not independently accept provider data-channel
  tool events. Application work still goes through the shared intent queue and
  its own render/Action settlement result.
- `runtime.voice.speech_ended {connectionId, attemptId, speechId}`: Cloud's
  server-owned semantic endpointing has finalized one live voice utterance. Do
  not emit it for typed input or history hydration.
- `runtime.voice.output_started {connectionId, attemptId, outputId, afterInterruptionId?, afterSpeechId?}`: confirms a fresh provider output boundary. Correlate `afterSpeechId` to the live `speech_ended` that caused the response, and `afterInterruptionId` to the cancellation it resumes. The SDK measures per-turn boundary and inbound RTP timing proxies; it never claims audible playback. It keeps interrupted output muted until the exact interruption ID returns.
- `runtime.voice.history {connectionId, attemptId, entries}`. Entries have
  `{id, role, text?, delivery: "complete" | "uncertain", modality?: "speech" | "text" | "other", revision?: number}`. `modality` distinguishes spoken input from typed or other canonical text; omitted modality is conservatively treated as non-speech. `revision` increases monotonically per item when authoritative content or delivery changes. Send the initial
  canonical snapshot before enabling microphone transmission. The browser may
  include a locally disabled microphone track in its initial offer; keep it
  disabled until SDP is applied, the local RTC peer is connected, this history
  is received and `runtime.voice.ready` arrives. Then send additive snapshots
  as finalized shared voice/text history changes. Keep item IDs stable
  across snapshots; the SDK suppresses IDs it has already projected. The initial
  snapshot is exposed as canonical-history fragments, not newly spoken captions
  or recovery speech. Later new completed speech items enter live transcript
  observations; typed, other, and uncertain items remain history-only. Updates
  to existing IDs revise their canonical-history fragment rather than replaying
  it as live speech. The adapter retains exact revision state for the first
  4,096 history IDs per attempt; after that bound is reached, new items remain
  history-only rather than being reclassified after identity eviction. Cloud is
  the sole canonical history writer; client captions are
  observations, not writes. On interruption, mark assistant output uncertain
  unless delivery is reliably established. Do not recover uncertain assistant
  text as certainly heard (prefer omitting its text).
- `runtime.voice.closed {connectionId, attemptId, reason}` where reason is
  `stopped`, `revoked`, `expired`, or `failed`. The SDK also sends this terminal
  notification to local voice subscribers on stop, authorization loss, expiry,
  and transport loss, and rejects pending SDP work; it does not claim remote
  provider closure.

## Cloud implementation obligations / non-guarantees

This SDK contract is not evidence that Cloud currently implements it. Cloud
must authenticate every voice frame against the current socket admission and
attempt, ignore stale generations, make activation explicit, use server-only
project voice configuration/BYOK, create the OpenAI SDP exchange server-side,
and keep the Runtime Session Durable Object as the sole provider sideband,
reservation, configuration, authorization, history and provider-tool owner.
The server must never accept client provider settings or credentials. A
server-owned three-second sideband grace, immediate revocation, configurable
60-second idle timeout and 30-minute maximum lifetime remain server policy.
Cloud owns semantic endpointing: use server-side VAD for ordinary user-turn
boundaries. Browser VAD is only a local barge-in mute/interrupt safety path; it
must not commit input audio, end a semantic turn, or trigger a response. Ordinary
configuration changes apply to the next activation.

Cloud must clear/cancel its own provider output on interruption and emit
`runtime.voice.output_started` with the matching `afterInterruptionId` only for a
new output boundary after that cancellation. It must not reuse a pre-interrupt
output identity. It must deduplicate sideband tool events, never replay unknown
application outcomes, correlate
Engine turns into canonical shared text/voice history, and make all attempt
close outcomes explicit. A server close event is bounded confirmation only;
absence of it is not evidence of closure. Reconnecting the socket does not
resume/replay an unknown provider action. The SDK's control-channel implementation
alone does not provide authoritative timers, revocation, reservation closure,
recovery of missed sideband events, or reliable knowledge of what words were
heard. OpenAI truncation does not return a truncated transcript, and local
`play()`/track events do not prove audibility.

## SDK usage

Create the regular authenticated Cloud connector and attach the adapter through
the realtime extension. Activation remains a user gesture through
`useVoice().connect()`; no provider key, provider settings, or model is passed to
the adapter:

```ts
import { CloudVoiceAdapter } from "@maelstrom-co/realtime-openai/cloud";
import { maelstromRealtime } from "@maelstrom-co/react-realtime";

const realtime = maelstromRealtime({
  createAdapter: () => new CloudVoiceAdapter(cloudConnector),
});
// In a user-gesture handler:
await voice.connect();
```

Use `orchestrator.agent.enqueueMessage(text)` for typed turns on the same Orchestrator as voice. The React bridge supplies `enqueueAgentMessage` automatically; a vanilla `RealtimeInstance` must set `enqueueAgentMessage: orchestrator.agent.enqueueMessage`. Both paths send agent utterances. Direct `sendMessage` remains immediate and does not participate in this queue.

The returned ticket has `inputId` and `result`. Await `result` for the terminal run and its own UI batches, not `finished` alone. Only `applied` confirms a change. This requires a `ui_only` run; agent-loop runs can deliver additional changes after `finished`, so their screen outcome remains `unknown`. `no_change` is not proof of an action. Do not retry unknown or partially applied work. Aborting a queued ticket only cancels it before dispatch.

Cloud owns durable, shared, finalized text/voice history and must project its
updates using stable item IDs on the admitted socket. The SDK's bounded local metrics report activation-to-ready,
server-semantic-speech-end-to-correlated-output-boundary, first inbound RTP
bytes after that boundary, and interruption-to-local-mute. RTC packet-loss and
jitter stats are sampled after output starts when the browser exposes them and
are connection-level transport-quality proxies. Timing values do not prove
speech-end-to-audible-playback or acoustic silence. No content, SDP, arguments, or credentials are
included in these metrics.

The SDK provides the public `@maelstrom-co/realtime-openai/cloud` adapter and validates
and transports this additive contract. Socket and adapter fixtures exercise
wire admission and browser lifecycle without live provider calls. Cloud
interoperability, server authority/history behavior, and acoustic quality remain
unverified until Cloud conformance and real-device validation.
