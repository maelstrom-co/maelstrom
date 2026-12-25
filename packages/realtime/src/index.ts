/**
 * `@maelstrom-co/realtime` — provider-agnostic realtime voice session core.
 *
 * Wires a realtime LLM voice provider (OpenAI, Google, …) to a Maelstrom
 * instance via {@link RealtimeProviderAdapter}. This package owns the
 * Maelstrom-shaped logic — tool routing, speak-after-render ordering,
 * latest-wins grounding, barge-in handling, and sidechannel events — fully
 * provider-agnostic and unit-tested against a mock adapter. Concrete
 * provider transports ship as sibling packages (`@maelstrom-co/realtime-openai`,
 * `@maelstrom-co/realtime-livekit`, …) that implement
 * {@link RealtimeProviderAdapter} — import from those packages, not this
 * barrel, to pull one in.
 */

export type { ConnectAttempt } from './lib/connect-race-guard.js';
export { ConnectRaceGuard } from './lib/connect-race-guard.js';
export type {
  RealtimeDiagnosticAttachment,
  RealtimeTelemetryAttachment,
} from './lib/diagnostics.js';
export {
  attachRealtimeDiagnostics,
  attachRealtimeTelemetry,
} from './lib/diagnostics.js';
export type {
  GreetingCoordinatorLifecycle,
  GreetingCoordinatorSnapshot,
  GreetingRunContext,
  GreetingTerminalReason,
} from './lib/greeting-coordinator.js';
export { GreetingCoordinator } from './lib/greeting-coordinator.js';
export { groundedDebounce } from './lib/realtime-session/grounding-debounce.js';
export {
  REALTIME_CLIENT_TOOL_DEFINITIONS,
  type RealtimeClientToolName,
} from './lib/realtime-session/realtime-tool-definitions.js';
export type {
  AdapterAudioStreams,
  AdapterConnectOptions,
  AdapterDiagnosticObservation,
  AdapterDiagnosticResponse,
  AdapterDiagnosticSource,
  AdapterGeneratedOpening,
  AdapterInputControl,
  AdapterPlaybackControl,
  AdapterTransportSnapshot,
  AdapterTurnControl,
  AdapterVoiceObservation,
  AdapterVoiceObservations,
  GreetingSpeechResult,
  RealtimeAdapterEvent,
  RealtimeGreetingAdapter,
  RealtimeProviderAdapter,
  RealtimeToolSpec,
  RealtimeTransportAdapter,
  ToolResult,
  ToolResultDeliveryStatus,
  TurnMode,
  SubmitIntentToolResult,
  TurnModeEvent,
} from './lib/realtime-session/provider-adapter.types.js';
export { isRealtimeGreetingAdapter } from './lib/realtime-session/provider-adapter.types.js';
export { RealtimeSession } from './lib/realtime-session/realtime-session.js';
export type {
  ContinuousTranscriptOptions,
  GreetingState,
  RealtimeInstance,
  RealtimeSessionOptions,
  SubmitIntentResult,
  SummarizeFn,
} from './lib/realtime-session/realtime-session.types.js';
export type {
  VoiceRecoveryFragment,
  VoiceRecoveryOutcome,
  VoiceRecoverySnapshot,
} from './lib/realtime-session/realtime-session-memory.js';
export { RealtimeSessionMemory } from './lib/realtime-session/realtime-session-memory.js';
export type {
  MediaEvent,
  OpeningClaimedEvent,
  ProcessingEvent,
  SessionEvent,
  SessionEventHandler,
  SessionEventSource,
  SessionLifecycleEvent,
  SessionStartedEvent,
  TimingEvent,
  ToolCallEvent,
  ToolCalledEvent,
  ToolCancelledEvent,
  ToolLaterOutcomeEvent,
  ToolLaterOutcomeType,
  ToolOutcomeEvent,
  ToolResultEvent,
  ToolSubmittedEvent,
  TranscriptEntryEvent,
  TranscriptFragmentEvent,
} from './lib/realtime-session/session-event-bus.js';
export type { RealtimeVoiceErrorCode } from './lib/realtime-voice-error.js';
export { RealtimeVoiceError } from './lib/realtime-voice-error.js';
export type { TranscriptObservationFeedOptions } from './lib/transcript-observation-feed.js';
export { TranscriptObservationFeed } from './lib/transcript-observation-feed.js';
