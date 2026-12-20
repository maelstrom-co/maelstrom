import type {
  CapabilitySnapshot,
  TimedTranscriptFragment,
  UIStructuralSnapshot,
  Unsubscribe,
  VoiceMediaObservation,
  VoiceSessionState,
} from '@maelstrom-co/client';
import type {
  DiagnosticMetadata,
  MessageId,
  ToolCallId,
} from '@maelstrom-co/protocol';

import type { VoiceRecoverySnapshot } from './realtime-session-memory.js';

/**
 * A single tool exposed to the realtime model, in provider-neutral form.
 * Concrete adapters translate this into whatever shape their provider's
 * session-config wire format wants (OpenAI's `tools[]`, Google's
 * `functionDeclarations`, …).
 */
export interface RealtimeToolSpec<Name extends string = string> {
  readonly name: Name;
  readonly description: string;
  /** JSON Schema for the tool's arguments object. */
  readonly parametersJsonSchema: unknown;
}

/** Options a `RealtimeSession` hands an adapter on `connect`. */
export interface AdapterConnectOptions {
  readonly tools: readonly RealtimeToolSpec[];
  readonly instructions: string;
  /** Tool-routing instructions for a separate managed backend. Adapters without one ignore this field; managed adapters fall back to `instructions` when omitted. */
  readonly backendInstructions?: string;
  /**
   * Conversation-only instructions for providers with a separate conversational
   * frontend. `backendInstructions` (or `instructions` when absent) and `tools`
   * configure their managed tool backend.
   * Legacy adapters may ignore this field and keep their existing instruction path.
   */
  readonly conversationInstructions?: string;
  /** Concise observed UI data for adapters that seed grounding when ready; never behavioral instructions. */
  readonly getInitialGrounding?: () => string;
  /** Lazy bounded application evidence for startup recovery; never provider commands or authoritative final turns. */
  readonly getRecoveryContext?: () => VoiceRecoverySnapshot;
  /**
   * Whether this connection may present the configured fixed greeting.
   * Defaults to `true` for direct adapter callers. RealtimeSession always sets
   * this explicitly so reconnects with terminal greeting proof can skip
   * greeting-only microphone preparation.
   */
  readonly prepareGreeting?: boolean;
}

/** Provider-neutral turn-boundary mode established for the current connection. */
export type TurnMode = 'automatic' | 'manual';

/**
 * Reports the usable turn mode for the current adapter connection. `error` is
 * present only when attempted automatic control degraded to manual mode; a
 * clean event clears any diagnostic retained from an earlier mode.
 */
export interface TurnModeEvent {
  /** Event discriminator. */
  readonly type: 'turn_mode';
  /**
   * Mode ready for consumers when this event is delivered. Before emitting
   * `manual`, an adapter must expose its current {@link AdapterTurnControl}.
   * An adapter whose control offers `setTurnMode` also exposes it before
   * emitting `automatic`.
   */
  readonly mode: TurnMode;
  /** Automatic-mode degradation cause; omitted for a clean mode transition. */
  readonly error?: unknown;
}

/**
 * Legacy events a `RealtimeProviderAdapter` emits toward `RealtimeSession`.
 * Continuous media and timestamped fragments use the separate
 * {@link AdapterVoiceObservations} channel, preserving exhaustive consumers.
 */
export type RealtimeAdapterEvent =
  | {
      readonly type: 'tool_call';
      readonly callId: ToolCallId;
      readonly name: string;
      readonly argumentsJson: string;
    }
  | {
      readonly type: 'transcript';
      readonly role: 'user' | 'assistant';
      readonly text: string;
      readonly final: boolean;
    }
  | { readonly type: 'speech_started' }
  | {
      /** UI-facing provider lifecycle or turn activity. */
      readonly type: 'state';
      /**
       * `idle` ends the connection lifetime and retires pending voice work;
       * `connected` means live turn-idle and does not retire work. Bare `error`
       * preserves startup presentation; runtime connection failures must emit
       * an error event carrying RealtimeVoiceError for terminal cleanup.
       */
      readonly state: VoiceSessionState;
    }
  | TurnModeEvent
  | { readonly type: 'error'; readonly error: unknown };

/**
 * Live audio streams a provider session is currently using, for UI metering
 * (voice orbs, level indicators). Fields are undefined before connect, after
 * disconnect, and — for `playback` — until the provider attaches its remote
 * audio track.
 */
export interface AdapterAudioStreams {
  readonly mic?: MediaStream;
  readonly playback?: MediaStream;
}

/**
 * Manual turn-boundary control. An adapter exposes it whenever it can do
 * manual turns on the current connection, in either mode; the retained
 * `turnMode` alone says which mode is active. `startTurn` opens the mic / STT
 * stream, while `endTurn` flushes or mutes it. An adapter may expose or replace
 * this control dynamically, for example when automatic detection degrades;
 * adapters that cannot do manual turns on a connection omit it.
 *
 * An implementation decides what starting and ending a turn means; for example,
 * it may unmute a microphone, open an STT stream, or flush buffered audio.
 * Depending on the provider, calls while disconnected or with no captured
 * audio may be no-ops, and an empty turn may produce no transcript.
 * Operational failures may arrive as adapter error events while these promises
 * resolve. For a fatal {@link RealtimeVoiceError}, `RealtimeSession` exposes
 * `state === 'error'` and preserves the cause in `lastError`, so consumers must
 * observe both values.
 * {@link OpenAIAdapter} omits `turnControl` because OpenAI Realtime owns turn
 * detection. `OpenAILiveAdapter` exposes it with `setTurnMode` on every
 * established connection, gating microphone capture without forcing a reply.
 *
 * Invariant: `RealtimeSession` NEVER calls these methods — they exist purely
 * for the binding/UI layer to drive. The session stays agnostic to whether a
 * provider is push-to-talk; only the surface that renders controls acts on
 * this capability.
 */
export interface AdapterTurnControl {
  /** Request the provider-defined start of a user turn; this may be a no-op. */
  startTurn(): Promise<void>;
  /** Request the provider-defined end of a turn; an empty turn may produce no transcript. */
  endTurn(): Promise<void>;
  /**
   * Switches the current connection between manual and automatic turns
   * without reconnecting. Present only while the connection can change mode;
   * absent means the current mode is the only one available. The adapter
   * reports the new mode with a `turn_mode` event, and a request for the
   * active mode is a no-op.
   */
  setTurnMode?(mode: TurnMode): Promise<void>;
}

/**
 * Optional microphone input gate owned by an adapter. `setInputEnabled(false)`
 * stops capturing user speech without disconnecting the session, cancelling
 * in-flight tool work, or altering playback. `setInputEnabled(true)` restores
 * capture on the same connection. The gate is independent of
 * {@link AdapterTurnControl}: a turn started while input is disabled stays
 * silent until input is enabled again.
 */
export interface AdapterInputControl {
  /**
   * Enables or disables microphone input on the current connection. Calls while
   * disconnected or matching the current state may be no-ops.
   */
  setInputEnabled(enabled: boolean): void | Promise<void>;
}

/**
 * Result of a settled `submit_intent` tool call, as `RealtimeSession` hands it to
 * {@link RealtimeProviderAdapter.sendToolResult}. Both speak-worthy fields are
 * carried separately rather than pre-collapsed to one string, because each
 * transport phrases the reply differently: a speech-native provider (OpenAI)
 * posts the whole object and lets its own model choose the wording from both,
 * while a cascaded TTS provider (LiveKit) has no model and speaks
 * `userMessage ?? summary` verbatim.
 *
 * Keeping the fields typed here is the point of the type: renaming one is a
 * compile error in every adapter that reads it, never a silent empty utterance.
 */
export interface SubmitIntentToolResult {
  /**
   * Whether the intent applied. `false` carries a user-facing `summary`
   * explaining why (bad request, render failure, still busy). On the agent
   * message path it reports that the agent run ended successfully, and the
   * run's UI changes may still be applying.
   */
  readonly ok: boolean;
  /**
   * Structural description derived from the post-render snapshot, or a fixed
   * sentence when an agent run ended without a reply. The fallback an adapter
   * speaks when there is no `userMessage`. Absent only when an agent run's
   * reply is the whole answer.
   */
  readonly summary?: string;
  /**
   * The engine LLM's own conversational reply, already phrased for speech.
   * Preferred over `summary` when present; absent (or empty/whitespace) when
   * the engine produced no reply.
   */
  readonly userMessage?: string;
}

/**
 * Everything an adapter can receive at {@link RealtimeProviderAdapter.sendToolResult}:
 * either the dual-field {@link SubmitIntentToolResult} from `submit_intent`, or a raw
 * snapshot from the read-only `get_ui_state` / `get_capabilities` pulls (which
 * a speech-native model reads as JSON, and a speaking adapter serializes rather
 * than voicing). The `ok` field is present only on {@link SubmitIntentToolResult},
 * so adapters discriminate on it.
 */
export type ToolResult =
  | SubmitIntentToolResult
  | UIStructuralSnapshot
  | CapabilitySnapshot;

/** Settled application outcome accompanying a submit_intent result. */
export type ToolResultDeliveryStatus =
  | 'applied'
  | 'not_submitted'
  | 'unknown'
  | 'failed';

/**
 * Provider-neutral transport lifecycle and observations, independently usable
 * before a provider has a Maelstrom tool integration. Options belong to the
 * implemented transport. RealtimeSession requires RealtimeProviderAdapter.
 */
export interface RealtimeTransportAdapter<Options = AdapterConnectOptions> {
  /** Optional projected provider evidence. Subscription enables diagnostics without starting transport work. */
  readonly diagnostics?: AdapterDiagnosticSource;
  /** Optional continuous media and transcript evidence. */
  readonly observations?: AdapterVoiceObservations;
  /** Optional playback-recovery capability when browser autoplay can block output. */
  readonly playbackControl?: AdapterPlaybackControl;
  /** Starts one explicit connection attempt from a user action. */
  connect(opts: Options): Promise<void>;
  /** Releases local participation and bounds provider finalization. */
  disconnect(): Promise<void>;
  /** Current media streams for metering. */
  getAudioStreams(): AdapterAudioStreams;
  /** Subscribes to lifecycle events. */
  on(handler: (event: RealtimeAdapterEvent) => void): Unsubscribe;
}

/** A transport with the implemented Maelstrom tool and grounding integration. */
export interface RealtimeProviderAdapter extends RealtimeTransportAdapter {
  /** Optional transport facts. Native generation is independent of RealtimeSession generation. */
  getTransportSnapshot?(): AdapterTransportSnapshot;
  /**
   * Continuous transcript and media evidence, separate from the legacy
   * exhaustive event union. Every adapter defines the feed; each event kind
   * within it is optional, and media an adapter never reports stays `unknown`.
   * Providers without media timestamps can use `TranscriptObservationFeed`.
   */
  readonly observations: AdapterVoiceObservations;
  /** Route voice tools through the connection's scoped FIFO instead of an Agent override. */
  readonly useIntentScope?: boolean;
  /** Requires per-run application settlement on the shared agent lane. */
  readonly useAgentQueue?: boolean;
  /** Optional natural-opening request; it does not satisfy the fixed-text greeting contract. */
  readonly generatedOpening?: AdapterGeneratedOpening;
  /** Optional quiet recovery update for application outcomes that settle after reconnect. Never replays tools. */
  readonly recovery?: {
    readonly update: (snapshot: VoiceRecoverySnapshot) => void;
  };
  /**
   * Opens the provider connection. The adapter mints its own ephemeral
   * credential internally on connect — `RealtimeSession` never passes one
   * in.
   */
  connect(opts: AdapterConnectOptions): Promise<void>;
  disconnect(): Promise<void>;
  /** Streams for UI metering. Never throws; absent streams are undefined. */
  getAudioStreams(): AdapterAudioStreams;
  /** Sends a tool result to the provider, with optional settled status for submit_intent. */
  sendToolResult(
    callId: ToolCallId,
    output: ToolResult,
    deliveryStatus?: ToolResultDeliveryStatus,
  ): Promise<void>;
  /**
   * Pushes a terse grounding string into the model's context. The adapter
   * owns whatever latest-wins mechanics apply at the wire/session level
   * (e.g. overwriting session instructions rather than queuing utterances);
   * `RealtimeSession` additionally debounces calls into this method so the
   * adapter is never asked to collapse a rapid burst on its own.
   */
  injectGrounding(text: string): void;
  on(handler: (event: RealtimeAdapterEvent) => void): Unsubscribe;
  /**
   * Turn control for the current connection generation. It may appear,
   * change, or disappear as the adapter establishes or leaves a mode in which
   * it can do manual turns; adapters that cannot do manual turns omit it.
   *
   * Invariant: `RealtimeSession` never invokes this. It delegates the current
   * value to binding/UI code while retained `turnMode` is `manual`, or in
   * either mode when the control offers `setTurnMode`.
   */
  readonly turnControl?: AdapterTurnControl;
  /**
   * Optional microphone input gate for muting user capture while keeping the
   * voice connection, in-flight tool work, and playback alive. Without it
   * `RealtimeSession.setInputMuted(true)` is ignored and `inputMuted` stays
   * `false`.
   */
  readonly inputControl?: AdapterInputControl;
  /**
   * Optional playback-recovery capability for adapters whose browser audio
   * output can be blocked by autoplay policy.
   */
  readonly playbackControl?: AdapterPlaybackControl;
}

/** Provider-reported response identity and lifecycle, independent of native event names. */
export type AdapterDiagnosticResponse =
  | {
      /** Opaque response identity within the provider lifetime and generation. */
      readonly id: string;
      /** Start or intermediate evidence; neither establishes a terminal outcome. */
      readonly phase: 'started' | 'observed';
    }
  | {
      /** Opaque response identity within the provider lifetime and generation. */
      readonly id: string;
      /** Provider response processing ended; audio completion remains independent. */
      readonly phase: 'finished';
      /** Reported terminal outcome; omission preserves an unknown result. */
      readonly outcome?: 'succeeded' | 'failed' | 'cancelled' | 'incomplete';
    };

/** Projected provider facts, separate from raw native envelopes and voice media. */
export interface AdapterDiagnosticObservation {
  /** Provider-local category; consumers place it beneath a reserved voice namespace. */
  readonly kind: string;
  /** Native provider generation, independent of the session's generation. */
  readonly providerGeneration: number;
  /** Scalar facts without prompts, arguments, instructions, credentials, or audio. */
  readonly metadata: DiagnosticMetadata;
  /** Optional normalized response evidence; native metadata alone does not establish its lifecycle. */
  readonly response?: AdapterDiagnosticResponse;
  /** Allowlisted application content, evaluated only by explicit recording. */
  readonly readContent?: () => unknown;
}

/** Optional provider diagnostics. Observers cannot change provider behavior. */
export interface AdapterDiagnosticSource {
  /** Observes subsequent projected facts until released; no raw envelopes are exposed. */
  subscribe(
    observer: (observation: AdapterDiagnosticObservation) => void,
  ): Unsubscribe;
}

/** Provider-neutral transport facts available for diagnostic projection. */
export interface AdapterTransportSnapshot {
  /** Native attempt count, independent of the session's generation. */
  readonly generation: number;
  /** Provider-reported lifecycle state. */
  readonly state: string;
  /** Reported cumulative usage when available. */
  readonly usageSeconds?: number;
  /** Reported final usage when available. */
  readonly finalUsageSeconds?: number;
  /** Reported context fraction when available. */
  readonly contextUsageRatio?: number;
  /** Provider finalization state when available. */
  readonly finalization?: string;
  /** Playback acceptance state when available; not proof of audibility. */
  readonly playback?: string;
}

/** Continuous provider evidence. This channel never implies a legacy final turn. */
export type AdapterVoiceObservation =
  | {
      /** Media observation discriminator. */
      readonly type: 'media';
      /** Only fields backed by current evidence; other fields retain their value. */
      readonly media: Partial<VoiceMediaObservation>;
    }
  | {
      /** Timed fragment discriminator. */
      readonly type: 'fragment';
      /** New or revised raw fragment on this connection's media timeline. */
      readonly fragment: TimedTranscriptFragment;
    }
  | {
      /** Provider processing state discriminator. */
      readonly type: 'processing';
      /** Whether provider processing is active or on standby for the current connection. */
      readonly processing: 'standby' | 'active';
    };

/** Adapter evidence channel, subscribed before connection setup and released on teardown. */
export interface AdapterVoiceObservations {
  /** Observes current-generation provider evidence; adapters must fence stale transport callbacks. */
  subscribe(handler: (event: AdapterVoiceObservation) => void): Unsubscribe;
}

/** Natural-opening capability for providers that generate their own wording. */
export interface AdapterGeneratedOpening {
  /** Optional output readiness gate. Omission permits an immediate opening claim. */
  readonly readiness?: {
    /** Whether playback has been accepted for the current connection, not proof of audibility. */
    getSnapshot(): boolean;
    /** Observes readiness changes. The returned disposer releases the subscription. */
    subscribe(handler: () => void): Unsubscribe;
  };
  /**
   * Requests a natural opening. Resolution proves only request acceptance, not
   * speech delivery. Publish actual words only through observed transcripts.
   * Rejection may follow a send, so callers must not automatically retry.
   */
  request(instructions: string): Promise<void>;
}

/**
 * Optional playback-recovery capability for adapters whose browser audio
 * output can be blocked by autoplay policy. Adapters that do not expose
 * browser playback blocking omit this field.
 */
export interface AdapterPlaybackControl {
  /**
   * Whether the adapter's current remote audio playback is blocked by browser
   * autoplay policy and waiting for a user gesture to resume.
   */
  isBlocked(): boolean;
  /**
   * Subscribes to playback-blocked state changes. The returned disposer
   * releases the subscription.
   */
  subscribe(handler: () => void): Unsubscribe;
  /**
   * Retries blocked audio playback within the caller's user gesture.
   * Resolution proves browser play acceptance, not audibility.
   */
  resume(): Promise<void>;
}

/** Verdict of a greeting speech attempt. */
export type GreetingSpeechResult = 'accepted' | 'not_started';

/**
 * Optional greeting-only capability. A provider opts in by also implementing
 * this; base {@link RealtimeProviderAdapter} gets no greeting methods.
 */
export interface RealtimeGreetingAdapter extends RealtimeProviderAdapter {
  /**
   * Unlock audio synchronously within a user gesture (the click that calls
   * `RealtimeSession.connect()`). Must never throw. Failures are not reported
   * from this call — they surface later via speech `not_started` (or adapter
   * events). Called at most once per real connection attempt.
   */
  activateAudio(): void;
  /**
   * Speak the exact configured text once. Call `onPlaybackStart` at the
   * provider's closest reliable playout-start boundary. Local players can use
   * the exact source start; remote transports may only prove that their first
   * frame entered the playout queue. Providers that never start must not call it.
   * `not_started` proves no provider
   * send or playback began — the only retriable outcome. `accepted` is
   * terminal: delivery is ambiguous past invocation and is never retried.
   */
  speakAssistantText(args: {
    readonly id: MessageId;
    readonly text: string;
    readonly signal: AbortSignal;
    /** Called at most once at the provider's documented playout-start boundary. */
    readonly onPlaybackStart?: () => void;
  }): Promise<GreetingSpeechResult>;
}

/** Structural guard mirroring `isAcknowledgedAssistantConnector`. */
export function isRealtimeGreetingAdapter(
  adapter: RealtimeProviderAdapter,
): adapter is RealtimeGreetingAdapter {
  return (
    'activateAudio' in adapter &&
    'speakAssistantText' in adapter &&
    typeof (adapter as RealtimeGreetingAdapter).activateAudio === 'function' &&
    typeof (adapter as RealtimeGreetingAdapter).speakAssistantText ===
      'function'
  );
}
