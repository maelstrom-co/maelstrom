import type { CloudConnector } from '@maelstrom-co/client';
import type { CloudVoiceEvent } from '@maelstrom-co/client';
import { MessageId, ToolCallId } from '@maelstrom-co/protocol';
import type {
  AdapterAudioStreams,
  AdapterConnectOptions,
  AdapterDiagnosticObservation,
  AdapterDiagnosticSource,
  AdapterInputControl,
  RealtimeAdapterEvent,
  RealtimeProviderAdapter,
  ToolResult,
  ToolResultDeliveryStatus,
} from '@maelstrom-co/realtime';
import {
  RealtimeVoiceError,
  TranscriptObservationFeed,
} from '@maelstrom-co/realtime';
import type {
  BrowserVad,
  BrowserVadOptions,
  ResolvedBrowserVadConfig,
} from '@maelstrom-co/realtime-vad';
import {
  createBrowserVad,
  resolveBrowserVadConfig,
} from '@maelstrom-co/realtime-vad';

const HANDSHAKE_TIMEOUT_MS = 15_000;
const MAX_TRACKED_HISTORY_ITEMS_PER_ATTEMPT = 4_096;
type Listener = (event: RealtimeAdapterEvent) => void;
type Attempt = {
  id: string;
  peer?: RTCPeerConnection;
  stream?: MediaStream;
  vad?: BrowserVad;
  generation: number;
  startedAt: number;
  pendingInterruptionId?: string;
  cancel?: (error: Error) => void;
  cancelled?: Promise<never>;
  timedOut?: Promise<never>;
  deadline: number;
  history: Map<
    string,
    {
      readonly revision?: number;
      readonly signature: string;
    }
  >;
  historySaturated: boolean;
};

/** Optional browser-local speech detector settings; Cloud still owns endpointing. */
export interface CloudVoiceAdapterOptions {
  /** Enables local barge-in muting; this detector never selects provider or turn settings. */
  readonly vad?: boolean | BrowserVadOptions;
}

/**
 * Provider adapter for an already-admitted CloudConnector. Connection opens
 * only when RealtimeSession explicitly connects; Cloud creates/configures the
 * provider call and retains all provider credentials and sideband ownership.
 */
export class CloudVoiceAdapter implements RealtimeProviderAdapter {
  /** Cloud history is canonical and supplied before microphone publication. */
  readonly observations = new TranscriptObservationFeed();
  /** Cloud tools must enter the connection's ordinary scoped FIFO. */
  readonly useIntentScope = true;
  readonly inputControl: AdapterInputControl = {
    setInputEnabled: (enabled) => this.#setInputEnabled(enabled),
  };
  readonly diagnostics: AdapterDiagnosticSource = {
    subscribe: (observer) => {
      this.#diagnosticListeners.add(observer);
      return () => this.#diagnosticListeners.delete(observer);
    },
  };
  readonly playbackControl = {
    isBlocked: (): boolean => this.#playbackBlocked,
    subscribe: (handler: () => void): (() => void) => {
      this.#playbackListeners.add(handler);
      return () => this.#playbackListeners.delete(handler);
    },
    resume: async (): Promise<void> => {
      const attempt = this.#attempt;
      const audio = this.#audio;
      if (!audio || !attempt) return;
      try {
        await audio.play();
        if (this.#attempt !== attempt || this.#audio !== audio) return;
        this.#playbackBlocked = false;
      } catch {
        if (this.#attempt !== attempt || this.#audio !== audio) return;
        this.#playbackBlocked = true;
      }
      if (this.#attempt === attempt && this.#audio === audio)
        for (const listener of this.#playbackListeners) listener();
    },
  };
  readonly #connector: CloudConnector;
  readonly #vadConfig: ResolvedBrowserVadConfig;
  readonly #listeners = new Set<Listener>();
  readonly #calls = new Map<string, string>();
  readonly #invocations = new Set<string>();
  readonly #playbackListeners = new Set<() => void>();
  readonly #diagnosticListeners = new Set<
    (observation: AdapterDiagnosticObservation) => void
  >();
  readonly #speechEnds = new Map<string, number>();
  readonly #measuredOutputs = new Set<string>();
  #qualitySamples = 0;
  #audio: HTMLAudioElement | undefined;
  #playbackBlocked = false;
  #bargeInReady = false;
  #attempt: Attempt | undefined;
  #removeListener: (() => void) | undefined;
  #inputEnabled = true;
  #historyReady = false;
  #inputReady = false;
  #ready = false;
  #streams: AdapterAudioStreams = {};
  #generation = 0;

  /** Creates an adapter bound to the current Cloud session connector. */
  constructor(
    connector: CloudConnector,
    options: CloudVoiceAdapterOptions = {},
  ) {
    this.#connector = connector;
    this.#vadConfig = resolveBrowserVadConfig(options.vad ?? true);
  }

  /**
   * Explicitly activates Cloud voice, hydrates canonical history, then creates
   * a direct browser WebRTC peer using the server-created SDP answer.
   */
  async connect(_options: AdapterConnectOptions): Promise<void> {
    if (this.#attempt)
      throw new RealtimeVoiceError(
        'ALREADY_CONNECTED',
        'Cloud voice is already connected.',
      );
    const attempt: Attempt = {
      id: MessageId(),
      generation: ++this.#generation,
      startedAt: performance.now(),
      deadline: performance.now() + HANDSHAKE_TIMEOUT_MS,
      history: new Map(),
      historySaturated: false,
    };
    this.#attempt = attempt;
    this.#ready = false;
    this.#historyReady = false;
    this.#inputReady = false;
    this.#playbackBlocked = false;
    this.#bargeInReady = !this.#vadConfig.enabled;
    this.#calls.clear();
    this.#invocations.clear();
    this.#speechEnds.clear();
    this.#measuredOutputs.clear();
    this.#qualitySamples = 0;
    this.observations.restart();
    const ready = deferred<void>();
    const history = deferred<void>();
    const localRtcReady = deferred<void>();
    const handshake = Promise.all([
      ready.promise,
      history.promise,
      localRtcReady.promise,
    ]);
    // Activation may reject synchronously; the owning connect path awaits this later.
    void handshake.catch(() => {});
    const cancelled = deferred<never>();
    void cancelled.promise.catch(() => {});
    attempt.cancelled = cancelled.promise;
    attempt.cancel = (error) => {
      ready.reject(error);
      history.reject(error);
      localRtcReady.reject(error);
      cancelled.reject(error);
    };
    const timedOut = deferred<never>();
    void timedOut.promise.catch(() => {});
    attempt.timedOut = timedOut.promise;
    const timer = setTimeout(() => {
      const error = timeoutError();
      timedOut.reject(error);
      this.#fail(attempt, error);
    }, HANDSHAKE_TIMEOUT_MS);
    const isCurrent = (): boolean => this.#attempt === attempt;
    this.#removeListener = this.#connector.subscribeVoice((event) => {
      if (!isCurrent() || event.attemptId !== attempt.id) return;
      if (event.type === 'runtime.voice.ready') {
        this.#ready = true;
        this.#diagnose('activation_to_ready', {
          duration_ms: Math.max(0, performance.now() - attempt.startedAt),
          measurement: 'browser_observed_ready',
        });
        ready.resolve();
      } else if (event.type === 'runtime.voice.history') {
        const isHydration = !this.#historyReady;
        for (const entry of event.entries) {
          const previous = attempt.history.get(entry.id);
          const signature = JSON.stringify([
            entry.role,
            entry.text,
            entry.delivery,
            entry.modality ?? 'other',
          ]);
          if (
            previous &&
            ((entry.revision !== undefined &&
              previous.revision !== undefined &&
              entry.revision <= previous.revision) ||
              (entry.revision === undefined &&
                signature === previous.signature))
          )
            continue;
          if (previous) {
            const revision = entry.revision ?? previous.revision;
            attempt.history.set(entry.id, {
              signature,
              ...(revision === undefined ? {} : { revision }),
            });
          } else if (!attempt.historySaturated) {
            if (attempt.history.size < MAX_TRACKED_HISTORY_ITEMS_PER_ATTEMPT) {
              attempt.history.set(entry.id, {
                signature,
                ...(entry.revision === undefined
                  ? {}
                  : { revision: entry.revision }),
              });
            } else {
              attempt.historySaturated = true;
            }
          }
          const liveSpeech =
            !isHydration &&
            !previous &&
            !attempt.historySaturated &&
            entry.modality === 'speech' &&
            entry.delivery === 'complete' &&
            entry.text !== undefined;
          if (liveSpeech && entry.text !== undefined) {
            this.observations.complete(entry.id, entry.role, entry.text);
            this.#emit({
              type: 'transcript',
              role: entry.role,
              text: entry.text,
              final: true,
            });
          } else {
            this.observations.completeHistory(
              entry.id,
              entry.role,
              entry.text ?? '',
              entry.delivery,
            );
          }
        }
        this.#historyReady = true;
        history.resolve();
      } else if (event.type === 'runtime.voice.speech_ended') {
        this.#speechEnds.set(event.speechId, performance.now());
        while (this.#speechEnds.size > 64) {
          const oldest = this.#speechEnds.keys().next().value;
          if (oldest !== undefined) this.#speechEnds.delete(oldest);
        }
      } else if (event.type === 'runtime.voice.output_started') {
        if (
          event.afterInterruptionId !== undefined &&
          attempt.pendingInterruptionId === event.afterInterruptionId
        ) {
          attempt.pendingInterruptionId = undefined;
          const audio = this.#audio;
          if (audio) audio.muted = false;
        }
        if (event.afterSpeechId !== undefined)
          void this.#measureTurnOutput(
            attempt,
            event.afterSpeechId,
            event.outputId,
          );
        if (this.#qualitySamples < 32) {
          this.#qualitySamples++;
          setTimeout(() => {
            if (isCurrent() && attempt.peer)
              void this.#reportAudioQuality(attempt, attempt.peer);
          }, 1_000);
        }
      } else if (event.type === 'runtime.voice.tool_call') {
        this.#toolCall(attempt, event);
      } else if (event.type === 'runtime.voice.closed') {
        this.#fail(
          attempt,
          new RealtimeVoiceError(
            'CONNECTION_FAILED',
            `Cloud voice closed: ${event.reason}.`,
          ),
          false,
        );
      }
    });
    this.#emit({ type: 'state', state: 'connecting' });
    try {
      if (!isCurrent())
        throw new RealtimeVoiceError(
          'CONNECT_SUPERSEDED',
          'Cloud voice activation was superseded.',
        );
      // Register rejection handlers before activation can fail synchronously.
      this.#connector.activateVoice(attempt.id);
      const peer = new RTCPeerConnection();
      attempt.peer = peer;
      peer.ontrack = (event) => {
        if (!isCurrent()) return;
        const playback = event.streams[0];
        if (!playback) return;
        this.#streams = { ...this.#streams, playback };
        const audio = document.createElement('audio');
        this.#audio = audio;
        audio.autoplay = true;
        audio.muted =
          !this.#bargeInReady || attempt.pendingInterruptionId !== undefined;
        audio.srcObject = playback;
        void audio.play().then(
          () => {
            if (!isCurrent() || this.#audio !== audio) return;
            this.#playbackBlocked = false;
            for (const listener of this.#playbackListeners) listener();
          },
          () => {
            if (!isCurrent() || this.#audio !== audio) return;
            this.#playbackBlocked = true;
            for (const listener of this.#playbackListeners) listener();
          },
        );
      };
      peer.onconnectionstatechange = () => {
        if (!isCurrent()) return;
        if (peer.connectionState === 'connected') localRtcReady.resolve();
        if (
          peer.connectionState === 'failed' ||
          peer.connectionState === 'closed'
        ) {
          const error = new RealtimeVoiceError(
            'CONNECTION_FAILED',
            'Cloud voice peer connection failed.',
          );
          localRtcReady.reject(error);
          this.#fail(attempt, error);
        }
      };
      const capture = navigator.mediaDevices.getUserMedia({ audio: true });
      void capture
        .then((lateStream) => {
          if (!isCurrent() || performance.now() >= attempt.deadline) {
            lateStream.getTracks().forEach((track) => track.stop());
            return;
          }
          attempt.stream = lateStream;
        })
        .catch(() => {});
      const stream = await this.#awaitAttempt(attempt, capture);
      if (!isCurrent()) {
        stream.getTracks().forEach((track) => track.stop());
        throw new RealtimeVoiceError(
          'CONNECT_SUPERSEDED',
          'Cloud voice activation was superseded.',
        );
      }
      attempt.stream = stream;
      this.#streams = { ...this.#streams, mic: stream };
      for (const track of stream.getAudioTracks()) {
        track.enabled = false;
        peer.addTrack(track, stream);
      }
      const offer = await this.#awaitAttempt(attempt, peer.createOffer());
      if (!isCurrent())
        throw new RealtimeVoiceError(
          'CONNECT_SUPERSEDED',
          'Cloud voice activation was superseded.',
        );
      await this.#awaitAttempt(attempt, peer.setLocalDescription(offer));
      await this.#awaitAttempt(
        attempt,
        waitForIceGathering(peer, [cancelled.promise, timedOut.promise]),
      );
      const offerSdp = peer.localDescription?.sdp ?? offer.sdp ?? '';
      const answer = await this.#awaitAttempt(
        attempt,
        this.#connector.sendVoiceOffer(attempt.id, offerSdp),
      );
      if (!isCurrent())
        throw new RealtimeVoiceError(
          'CONNECT_SUPERSEDED',
          'Cloud voice activation was superseded.',
        );
      await this.#awaitAttempt(
        attempt,
        peer.setRemoteDescription({ type: 'answer', sdp: answer }),
      );
      if (peer.connectionState === 'connected') localRtcReady.resolve();
      await this.#awaitAttempt(attempt, handshake);
      if (!isCurrent())
        throw new RealtimeVoiceError(
          'CONNECT_SUPERSEDED',
          'Cloud voice activation was superseded.',
        );
      if (this.#vadConfig.enabled)
        await this.#awaitAttempt(
          attempt,
          this.#startBargeInVad(attempt, this.#vadConfig),
        );
      if (!isCurrent())
        throw new RealtimeVoiceError(
          'CONNECT_SUPERSEDED',
          'Cloud voice activation was superseded.',
        );
      this.#inputReady = true;
      this.#applyInputGate();
      this.#emit({ type: 'state', state: 'connected' });
    } catch (error) {
      this.#fail(
        attempt,
        error instanceof Error
          ? error
          : new RealtimeVoiceError(
              'CONNECTION_FAILED',
              'Cloud voice connection failed.',
            ),
      );
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Tears down local media immediately and asks Cloud to close the attempt. */
  async disconnect(): Promise<void> {
    const attempt = this.#attempt;
    if (!attempt) return;
    this.#attempt = undefined;
    this.#generation += 1;
    attempt.cancel?.(
      new RealtimeVoiceError(
        'CONNECT_SUPERSEDED',
        'Cloud voice activation was superseded.',
      ),
    );
    this.#removeListener?.();
    this.#removeListener = undefined;
    this.#closeLocal(attempt);
    try {
      this.#connector.stopVoice(attempt.id);
    } catch {
      /* local authority is already retired */
    }
    this.#emit({ type: 'state', state: 'idle' });
  }

  /** Returns current local and remote streams for UI metering. */
  getAudioStreams(): AdapterAudioStreams {
    return this.#streams;
  }

  /** Sends only the settled scoped-queue outcome to Cloud's sideband. */
  async sendToolResult(
    callId: string,
    result: ToolResult,
    deliveryStatus?: ToolResultDeliveryStatus,
  ): Promise<void> {
    const attempt = this.#attempt;
    const invocationId = this.#calls.get(callId);
    if (!attempt || !invocationId) return;
    const isIntentResult = 'ok' in result;
    const summary = isIntentResult
      ? boundUtf8Text(result.userMessage ?? result.summary ?? '', 2_048)
      : '';
    this.#connector.completeVoiceTool(attempt.id, invocationId, {
      status:
        deliveryStatus ?? (isIntentResult && result.ok ? 'applied' : 'failed'),
      summary,
    });
    this.#calls.delete(callId);
  }

  /** Cloud owns model context; browser grounding is intentionally not sent. */
  injectGrounding(_text: string): void {}
  /** Subscribes to provider-neutral lifecycle and tool events. */
  on(handler: Listener): () => void {
    this.#listeners.add(handler);
    return () => this.#listeners.delete(handler);
  }

  async #startBargeInVad(
    attempt: Attempt,
    config: Extract<ResolvedBrowserVadConfig, { enabled: true }>,
  ): Promise<void> {
    const stream = attempt.stream;
    if (!stream || this.#attempt !== attempt) return;
    const startup = createBrowserVad({
      stream,
      config,
      startTurn: async () => {
        if (this.#attempt !== attempt) return;
        const interruptionId = MessageId();
        attempt.pendingInterruptionId = interruptionId;
        const interruptedAt = performance.now();
        if (this.#audio) this.#audio.muted = true;
        this.#diagnose('interruption_to_local_mute', {
          duration_ms: Math.max(0, performance.now() - interruptedAt),
          measurement: 'local_mute_apply_not_audible_silence',
        });
        this.#connector.interruptVoice(attempt.id, interruptionId);
      },
      endTurn: async () => {},
      cancelTurn: async () => {},
      onFailure: async (cause) => {
        if (this.#attempt === attempt)
          this.#fail(
            attempt,
            new RealtimeVoiceError(
              'CONNECTION_FAILED',
              'Local speech interruption detection failed.',
              cause,
            ),
          );
      },
    });
    void startup
      .then((vad) => {
        if (this.#attempt !== attempt || performance.now() >= attempt.deadline)
          return vad.destroy();
        attempt.vad = vad;
        return undefined;
      })
      .catch(() => {});
    attempt.vad = await this.#awaitAttempt(attempt, startup);
    if (this.#attempt !== attempt) {
      await attempt.vad.destroy();
      return;
    }
    this.#bargeInReady = true;
    if (this.#audio && attempt.pendingInterruptionId === undefined)
      this.#audio.muted = false;
  }

  #setInputEnabled(enabled: boolean): void {
    this.#inputEnabled = enabled;
    this.#applyInputGate();
  }

  #applyInputGate(): void {
    const enabled =
      this.#inputEnabled &&
      this.#inputReady &&
      this.#ready &&
      this.#historyReady &&
      this.#bargeInReady;
    for (const track of this.#streams.mic?.getAudioTracks() ?? [])
      track.enabled = enabled;
  }

  async #awaitAttempt<T>(attempt: Attempt, operation: Promise<T>): Promise<T> {
    if (this.#attempt !== attempt) throw cancelledError();
    if (performance.now() >= attempt.deadline) throw timeoutError();
    const cancelled = attempt.cancelled;
    const timedOut = attempt.timedOut;
    if (!cancelled || !timedOut) throw cancelledError();
    const result = await Promise.race([operation, cancelled, timedOut]);
    if (this.#attempt !== attempt) throw cancelledError();
    if (performance.now() >= attempt.deadline) throw timeoutError();
    return result;
  }

  #toolCall(
    attempt: Attempt,
    event: Extract<CloudVoiceEvent, { type: 'runtime.voice.tool_call' }>,
  ): void {
    if (this.#attempt !== attempt || this.#invocations.has(event.invocationId))
      return;
    this.#invocations.add(event.invocationId);
    const callId = ToolCallId(MessageId());
    this.#calls.set(callId, event.invocationId);
    this.#emit({
      type: 'tool_call',
      callId,
      name: event.name,
      argumentsJson: event.argumentsJson,
    });
  }

  #fail(attempt: Attempt, error: Error, notifyCloud = true): void {
    if (this.#attempt !== attempt) return;
    this.#attempt = undefined;
    this.#generation += 1;
    attempt.cancel?.(error);
    this.#removeListener?.();
    this.#removeListener = undefined;
    this.#closeLocal(attempt);
    if (notifyCloud) {
      try {
        this.#connector.stopVoice(attempt.id);
      } catch {
        /* Cloud authorization may already be gone */
      }
    }
    this.#emit({ type: 'error', error });
    this.#emit({ type: 'state', state: 'idle' });
  }

  #closeLocal(attempt: Attempt): void {
    void attempt.vad?.destroy();
    attempt.peer?.close();
    attempt.stream?.getTracks().forEach((track) => track.stop());
    this.#streams = {};
    if (this.#audio) {
      this.#audio.pause();
      this.#audio.srcObject = null;
      this.#audio = undefined;
    }
    this.#calls.clear();
    this.#invocations.clear();
    this.#speechEnds.clear();
    this.#measuredOutputs.clear();
    this.#qualitySamples = 0;
    this.#ready = false;
    this.#historyReady = false;
    this.#inputEnabled = true;
    this.#bargeInReady = false;
    attempt.pendingInterruptionId = undefined;
  }

  #emit(event: RealtimeAdapterEvent): void {
    for (const listener of this.#listeners) listener(event);
  }

  async #measureTurnOutput(
    attempt: Attempt,
    speechId: string,
    outputId: string,
  ): Promise<void> {
    if (this.#measuredOutputs.has(outputId)) return;
    this.#measuredOutputs.add(outputId);
    if (this.#measuredOutputs.size > 64) {
      const oldest = this.#measuredOutputs.values().next().value;
      if (oldest !== undefined) this.#measuredOutputs.delete(oldest);
    }
    const speechEndedAt = this.#speechEnds.get(speechId);
    this.#speechEnds.delete(speechId);
    if (speechEndedAt === undefined) return;
    const startedAt = performance.now();
    this.#diagnose('speech_end_to_output_boundary', {
      duration_ms: Math.max(0, startedAt - speechEndedAt),
      measurement: 'correlated_server_output_boundary_proxy',
    });
    const peer = attempt.peer;
    if (!peer) return;
    try {
      const before = await peer.getStats();
      if (this.#attempt !== attempt) return;
      const baseline = inboundAudioBytes(before);
      if (baseline === undefined) return;
      for (let sample = 0; sample < 20; sample++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        if (this.#attempt !== attempt) return;
        const report = await peer.getStats();
        if (this.#attempt !== attempt) return;
        const current = inboundAudioBytes(report);
        if (current !== undefined && current > baseline) {
          this.#diagnose('speech_end_to_first_inbound_audio_bytes', {
            duration_ms: Math.max(0, performance.now() - speechEndedAt),
            measurement: 'correlated_rtp_bytes_not_audible_playback',
          });
          return;
        }
      }
    } catch {
      /* RTP sampling is optional and cannot affect voice operation. */
    }
  }

  async #reportAudioQuality(
    attempt: Attempt,
    peer: RTCPeerConnection,
  ): Promise<void> {
    try {
      const report = await peer.getStats();
      if (this.#attempt !== attempt) return;
      for (const stat of report.values()) {
        if (
          stat.type !== 'inbound-rtp' ||
          stat.kind !== 'audio' ||
          typeof stat.packetsReceived !== 'number' ||
          typeof stat.packetsLost !== 'number'
        )
          continue;
        const packets = stat.packetsReceived + stat.packetsLost;
        this.#diagnose('inbound_audio_quality_proxy', {
          packet_loss_ratio:
            packets > 0 ? Math.max(0, stat.packetsLost / packets) : null,
          jitter_ms:
            typeof stat.jitter === 'number' ? stat.jitter * 1_000 : null,
          measurement: 'browser_rtc_stats_not_perceived_quality',
        });
        return;
      }
    } catch {
      /* Quality stats are optional and cannot affect voice operation. */
    }
  }

  #diagnose(
    kind: string,
    metadata: AdapterDiagnosticObservation['metadata'],
  ): void {
    const observation: AdapterDiagnosticObservation = {
      kind,
      providerGeneration: this.#generation,
      metadata,
    };
    for (const listener of this.#diagnosticListeners) {
      try {
        listener(observation);
      } catch {
        /* Telemetry observers cannot affect voice operation. */
      }
    }
  }
}

function timeoutError(): RealtimeVoiceError {
  return new RealtimeVoiceError(
    'CONNECTION_FAILED',
    'Cloud voice handshake timed out.',
  );
}

function cancelledError(): RealtimeVoiceError {
  return new RealtimeVoiceError(
    'CONNECT_SUPERSEDED',
    'Cloud voice activation was superseded.',
  );
}

function waitForIceGathering(
  peer: RTCPeerConnection,
  abortSignals: readonly Promise<never>[],
): Promise<void> {
  if (peer.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const cleanup = (): void => {
      peer.removeEventListener('icegatheringstatechange', check);
    };
    const finish = (error?: unknown): void => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error === undefined) resolve();
      else reject(error);
    };
    const check = (): void => {
      if (peer.iceGatheringState === 'complete') finish();
    };
    peer.addEventListener('icegatheringstatechange', check);
    for (const abort of abortSignals)
      void abort.catch((error: unknown) => finish(error));
    check();
  });
}

function inboundAudioBytes(report: RTCStatsReport): number | undefined {
  let bytes = 0;
  let found = false;
  for (const stat of report.values()) {
    if (
      stat.type !== 'inbound-rtp' ||
      stat.kind !== 'audio' ||
      typeof stat.bytesReceived !== 'number'
    )
      continue;
    bytes += stat.bytesReceived;
    found = true;
  }
  return found ? bytes : undefined;
}

function boundUtf8Text(text: string, maxBytes: number): string {
  let result = '';
  let bytes = 0;
  for (const character of text) {
    const size = new TextEncoder().encode(character).byteLength;
    if (bytes + size > maxBytes) break;
    result += character;
    bytes += size;
  }
  return result;
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
