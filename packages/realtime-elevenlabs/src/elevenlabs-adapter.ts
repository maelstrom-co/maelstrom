import type { Unsubscribe, VoiceSessionState } from '@maelstrom-co/client';
import { ToolCallId } from '@maelstrom-co/protocol';
import type {
  AdapterAudioStreams,
  AdapterConnectOptions,
  AdapterInputControl,
  AdapterPlaybackControl,
  AdapterVoiceObservations,
  RealtimeAdapterEvent,
  RealtimeProviderAdapter,
  ToolResult,
} from '@maelstrom-co/realtime';
import {
  RealtimeVoiceError,
  TranscriptObservationFeed,
} from '@maelstrom-co/realtime';

import type { ElevenLabsAdapterOptions } from './elevenlabs-adapter.types.js';
import { parseFrame, validateConversationUrl } from './elevenlabs-protocol.js';

const START_TIMEOUT_MS = 15_000;
const CONTEXT_CLOSE_TIMEOUT_MS = 1_000;
const PLAYBACK_RESUME_TIMEOUT_MS = 5_000;
const MAX_BUFFERED_BYTES = 512_000;
const MAX_TOOL_CALLS = 512;
const MAX_TRACKED_TRANSCRIPT_UTTERANCES = 256;
const MAX_QUEUED_AUDIO_SECONDS = 5;

/** Direct browser WebSocket provider adapter for an ElevenAgents conversation. */
export class ElevenLabsAdapter implements RealtimeProviderAdapter {
  readonly #options: ElevenLabsAdapterOptions;
  readonly #handlers = new Set<(event: RealtimeAdapterEvent) => void>();
  readonly #transcripts = new TranscriptObservationFeed();
  #socket: WebSocket | undefined;
  #socketListeners:
    | {
        readonly socket: WebSocket;
        readonly message: (event: MessageEvent) => void;
        readonly error: () => void;
        readonly close: () => void;
      }
    | undefined;
  #stream: MediaStream | undefined;
  #context: AudioContext | undefined;
  #source: MediaStreamAudioSourceNode | undefined;
  #processor: ScriptProcessorNode | undefined;
  #captureCallback: ((event: AudioProcessingEvent) => void) | undefined;
  #gain: GainNode | undefined;
  #outputDestination: MediaStreamAudioDestinationNode | undefined;
  #generation = 0;
  #abort: AbortController | undefined;
  #ready = false;
  #muted = false;
  #outputFormat: AudioFormat | undefined;
  #inputFormat: AudioFormat | undefined;
  #lastAudioEvent = -1;
  #toolCalls = new Set<string>();
  #pendingTools = new Set<string>();
  #allowedToolNames = new Set<string>();
  #agentResponseIds = new Map<string, number>();
  #agentResponseTextIds = new Map<string, Set<number>>();
  #ambiguousAgentResponseTexts = new Set<string>();
  #agentResponseRecords = new Map<
    number,
    { readonly text: string; readonly responseId: string | undefined }
  >();
  #transcriptOrder = new Map<string, number | undefined>();
  #playbackSources = new Set<AudioBufferSourceNode>();
  #playbackTime = 0;

  /** A local capture gate; muting does not disconnect playback or tool work. */
  readonly inputControl: AdapterInputControl = {
    setInputEnabled: (enabled) => this.#setInputEnabled(enabled),
  };
  /** Resumes the current output context when called from a user gesture. */
  readonly playbackControl: AdapterPlaybackControl = {
    isBlocked: () => this.#context?.state === 'suspended',
    subscribe: (handler) => {
      this.#playbackHandlers.add(handler);
      return () => this.#playbackHandlers.delete(handler);
    },
    resume: async () => {
      const context = this.#context;
      const generation = this.#generation;
      if (context)
        await raceUntil(
          context.resume(),
          Date.now() + PLAYBACK_RESUME_TIMEOUT_MS,
          undefined,
          'ElevenLabs playback recovery timed out',
        );
      if (context === this.#context && generation === this.#generation)
        this.#notifyPlaybackState();
    },
  };
  readonly #playbackHandlers = new Set<() => void>();
  readonly observations: AdapterVoiceObservations = {
    subscribe: (handler) => this.#transcripts.subscribe(handler),
  };

  /** Creates an adapter with application-owned signed-URL bootstrap. */
  constructor(options: ElevenLabsAdapterOptions) {
    if (options.voiceId.trim().length === 0)
      throw new TypeError('ElevenLabs voiceId must not be empty');
    this.#options = options;
  }

  /** Connects directly to ElevenLabs using a fresh, validated signed URL. */
  async connect(opts: AdapterConnectOptions): Promise<void> {
    const deadline = Date.now() + START_TIMEOUT_MS;
    const generation = ++this.#generation;
    this.#abort?.abort();
    this.#abort = undefined;
    await raceUntil(
      this.#dispose(),
      deadline,
      undefined,
      'ElevenLabs cleanup timed out',
    );
    if (generation !== this.#generation)
      throw new RealtimeVoiceError(
        'CONNECT_SUPERSEDED',
        'ElevenLabs connection was superseded',
      );
    const abort = new AbortController();
    this.#abort = abort;
    this.#allowedToolNames = new Set(opts.tools.map((tool) => tool.name));
    this.#transcripts.restart();
    this.#lastAudioEvent = -1;
    this.#playbackTime = 0;
    this.#clearResponseCorrelations();
    this.#emitState('connecting');
    try {
      this.#assertCurrent(generation, abort);
      const signedUrl = await raceUntil(
        this.#options.getSignedUrl(abort.signal),
        deadline,
        abort.signal,
        'ElevenLabs bootstrap timed out',
      );
      this.#assertCurrent(generation, abort);
      const url = validateConversationUrl(signedUrl);
      const socket = this.#options.createWebSocket?.(url) ?? new WebSocket(url);
      if (!this.#isAttemptCurrent(generation, abort)) {
        try {
          socket.close();
        } catch {
          /* A stale constructor result is never retained. */
        }
        this.#assertCurrent(generation, abort);
      }
      this.#socket = socket;
      this.#listenToSocket(socket, generation, abort);
      await this.#open(socket, generation, abort.signal, deadline);
      this.#assertCurrent(generation, abort);
      const voiceId = this.#options.voiceId;
      if (typeof voiceId !== 'string' || voiceId.trim().length === 0)
        throw new RealtimeVoiceError(
          'CONNECTION_FAILED',
          'ElevenLabs voice configuration is invalid',
        );
      const initiationSent = this.#send({
        type: 'conversation_initiation_client_data',
        conversation_config_override: {
          agent: {
            prompt: {
              prompt: opts.conversationInstructions ?? opts.instructions,
            },
          },
          tts: { voice_id: voiceId },
        },
      });
      this.#assertCurrent(generation, abort);
      if (!initiationSent)
        throw new RealtimeVoiceError(
          'CONNECTION_FAILED',
          'ElevenLabs setup message could not be sent',
        );
      const metadata = await this.#waitForMetadata(
        socket,
        generation,
        abort.signal,
        deadline,
      );
      this.#inputFormat = metadata.input;
      this.#outputFormat = metadata.output;
      this.#ready = true;
      await this.#startAudio(generation, abort, deadline);
      this.#assertCurrent(generation, abort);
      this.#emit({ type: 'state', state: 'connected' }, () =>
        this.#isAttemptCurrent(generation, abort),
      );
      this.#assertCurrent(generation, abort);
    } catch (error) {
      if (!this.#ownsAttempt(generation, abort))
        throw new RealtimeVoiceError(
          'CONNECT_SUPERSEDED',
          'ElevenLabs connection was superseded',
        );
      abort.abort();
      if (this.#abort === abort) this.#abort = undefined;
      await this.#dispose();
      if (generation !== this.#generation)
        throw new RealtimeVoiceError(
          'CONNECT_SUPERSEDED',
          'ElevenLabs connection was superseded',
        );
      const safe = safeError(error);
      this.#emit({ type: 'error', error: safe });
      if (generation !== this.#generation)
        throw new RealtimeVoiceError(
          'CONNECT_SUPERSEDED',
          'ElevenLabs connection was superseded',
        );
      this.#emitState('error');
      throw safe;
    }
  }

  /** Stops capture, playback, timers, listeners and the owned socket. */
  async disconnect(): Promise<void> {
    const generation = ++this.#generation;
    this.#abort?.abort();
    this.#abort = undefined;
    await this.#dispose();
    if (generation === this.#generation) this.#emitState('idle');
  }

  /** Returns the current microphone stream for UI metering. */
  getAudioStreams(): AdapterAudioStreams {
    return { mic: this.#stream, playback: this.#outputDestination?.stream };
  }

  #listenToSocket(
    socket: WebSocket,
    generation: number,
    attempt: AbortController,
  ): void {
    const current = () =>
      this.#socket === socket && this.#isAttemptCurrent(generation, attempt);
    const listeners = {
      socket,
      message: (event: MessageEvent) => {
        if (current()) this.#onMessage(event);
      },
      error: () => {
        if (current()) this.#onSocketError();
      },
      close: () => {
        if (current()) this.#onSocketClose();
      },
    };
    this.#socketListeners = listeners;
    socket.addEventListener('message', listeners.message);
    if (!current()) return;
    socket.addEventListener('error', listeners.error);
    if (!current()) return;
    socket.addEventListener('close', listeners.close);
  }

  /** Sends one correlated client-tool result to the active conversation. */
  async sendToolResult(callId: ToolCallId, output: ToolResult): Promise<void> {
    const id = String(callId);
    if (!this.#ready || !this.#pendingTools.has(id)) return;
    this.#pendingTools.delete(id);
    const sent = this.#send({
      type: 'client_tool_result',
      tool_call_id: id,
      result: JSON.stringify(output),
      is_error: 'ok' in output && !output.ok,
    });
    if (!sent) throw new Error('ElevenLabs tool result could not be sent');
  }

  /** Pushes latest UI grounding to the provider as conversation context. */
  injectGrounding(text: string): void {
    if (!this.#ready) return;
    this.#send({ type: 'contextual_update', text });
  }

  /** Subscribes to sanitized provider lifecycle and tool events. */
  on(handler: (event: RealtimeAdapterEvent) => void): Unsubscribe {
    this.#handlers.add(handler);
    return () => this.#handlers.delete(handler);
  }

  #setInputEnabled(enabled: boolean): void {
    this.#muted = !enabled;
    for (const track of this.#stream?.getAudioTracks() ?? [])
      track.enabled = enabled;
    if (this.#processor)
      this.#processor.onaudioprocess = enabled
        ? (this.#captureCallback ?? null)
        : null;
  }

  readonly #onAudio = (event: AudioProcessingEvent): void => {
    if (
      this.#muted ||
      !this.#ready ||
      !this.#socket ||
      this.#socket.bufferedAmount > MAX_BUFFERED_BYTES ||
      !this.#inputFormat
    )
      return;
    const samples = resample(
      event.inputBuffer.getChannelData(0),
      event.inputBuffer.sampleRate,
      this.#inputFormat.sampleRate,
    );
    const bytes = encodePcm(samples, this.#inputFormat.encoding);
    this.#send({ user_audio_chunk: bytesToBase64(bytes) });
  };

  async #startAudio(
    generation: number,
    attempt: AbortController,
    deadline: number,
  ): Promise<void> {
    const context = (
      this.#options.createAudioContext ?? (() => new AudioContext())
    )();
    if (!this.#isAttemptCurrent(generation, attempt)) {
      void context.close().catch(() => {});
      this.#assertCurrent(generation, attempt);
    }
    this.#context = context;
    context.addEventListener('statechange', this.#onContextStateChange);
    this.#outputDestination = context.createMediaStreamDestination();
    this.#notifyPlaybackState();
    this.#assertCurrent(generation, attempt);
    await raceUntil(
      context.resume(),
      deadline,
      attempt.signal,
      'ElevenLabs audio startup timed out',
    );
    this.#assertCurrent(generation, attempt);
    this.#notifyPlaybackState();
    this.#assertCurrent(generation, attempt);

    const getUserMedia =
      this.#options.getUserMedia ??
      navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    this.#assertCurrent(generation, attempt);
    const streamPromise = getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    let streamDecision: 'pending' | 'adopted' | 'rejected' = 'pending';
    let observedStream: MediaStream | undefined;
    void streamPromise.then(
      (grantedStream) => {
        observedStream = grantedStream;
        if (streamDecision === 'rejected') stopTracks(grantedStream);
      },
      () => {},
    );
    let stream: MediaStream;
    try {
      stream = await raceUntil(
        streamPromise,
        deadline,
        attempt.signal,
        'ElevenLabs microphone startup timed out',
      );
    } catch (error) {
      streamDecision = 'rejected';
      if (observedStream) stopTracks(observedStream);
      throw error;
    }
    streamDecision = 'adopted';
    if (!this.#isAttemptCurrent(generation, attempt)) {
      stopTracks(stream);
      this.#assertCurrent(generation, attempt);
    }
    this.#stream = stream;
    for (const track of stream.getAudioTracks()) track.enabled = !this.#muted;
    const source = context.createMediaStreamSource(stream);
    const processor = context.createScriptProcessor(4096, 1, 1);
    const gain = context.createGain();
    gain.gain.value = 0;
    source.connect(processor);
    processor.connect(gain);
    gain.connect(context.destination);
    const capture = (event: AudioProcessingEvent): void => {
      if (
        this.#isAttemptCurrent(generation, attempt) &&
        this.#processor === processor
      )
        this.#onAudio(event);
    };
    this.#captureCallback = capture;
    processor.onaudioprocess = this.#muted ? null : capture;
    this.#source = source;
    this.#processor = processor;
    this.#gain = gain;
  }

  #onMessage = (event: MessageEvent): void => {
    const socket = this.#socket;
    const attempt = this.#abort;
    const generation = this.#generation;
    if (!socket || !attempt || typeof event.data !== 'string') return;
    const frame = parseFrame(event.data);
    if (!frame) return;
    if (frame.type === 'ping') {
      this.#send({ type: 'pong', event_id: frame.event_id });
    } else if (frame.type === 'interruption') {
      this.#lastAudioEvent = Number(frame.event_id);
      this.#playbackTime = this.#context?.currentTime ?? 0;
      for (const source of this.#playbackSources) {
        try {
          source.stop();
        } catch {
          /* Already ended. */
        }
      }
      this.#playbackSources.clear();
    } else if (frame.type === 'audio') {
      const id = Number(frame.event_id);
      if (Number.isFinite(id) && id < this.#lastAudioEvent) return;
      this.#playAudio(frame.audio_base_64);
    } else if (frame.type === 'client_tool_call') {
      const id = frame.tool_call_id;
      if (!id || id.trim().length === 0 || this.#toolCalls.has(id)) return;
      if (this.#toolCalls.size >= MAX_TOOL_CALLS) {
        this.#fail('ElevenLabs tool call limit reached');
        return;
      }
      this.#toolCalls.add(id);
      if (!this.#allowedToolNames.has(frame.tool_name)) {
        this.#send({
          type: 'client_tool_result',
          tool_call_id: id,
          result: JSON.stringify({ error: 'unsupported_tool' }),
          is_error: true,
        });
        return;
      }
      this.#pendingTools.add(id);
      this.#emit(
        {
          type: 'tool_call',
          callId: ToolCallId(id),
          name: frame.tool_name,
          argumentsJson: JSON.stringify(frame.parameters ?? {}),
        },
        () => this.#ownsMessage(socket, generation, attempt),
      );
    } else if (frame.type === 'user_transcription') {
      const id = `elevenlabs-user-${frame.event_id}`;
      if (frame.text.length > 0 || this.#transcriptOrder.has(id))
        this.#touchTranscript(id, undefined);
      this.#transcripts.complete(
        `elevenlabs-user-${frame.event_id}`,
        'user',
        frame.text,
      );
      if (!this.#ownsMessage(socket, generation, attempt)) return;
      this.#emit(
        {
          type: 'transcript',
          role: 'user',
          text: frame.text,
          final: true,
        },
        () => this.#ownsMessage(socket, generation, attempt),
      );
    } else if (frame.type === 'agent_response') {
      const previousEventId = frame.response_id
        ? this.#agentResponseIds.get(frame.response_id)
        : undefined;
      const eventId = previousEventId ?? frame.event_id;
      const isResend = previousEventId !== undefined;
      const id = `elevenlabs-agent-${eventId}`;
      this.#rememberAgentResponse(frame.text, eventId, frame.response_id);
      this.#transcripts.complete(id, 'assistant', frame.text);
      if (isResend || !this.#ownsMessage(socket, generation, attempt)) return;
      this.#emit(
        {
          type: 'transcript',
          role: 'assistant',
          text: frame.text,
          final: true,
        },
        () => this.#ownsMessage(socket, generation, attempt),
      );
    } else if (frame.type === 'agent_response_correction') {
      const originalId = frame.response_id
        ? this.#agentResponseIds.get(frame.response_id)
        : this.#uniqueAlias(
            this.#agentResponseTextIds,
            this.#ambiguousAgentResponseTexts,
            frame.original_agent_response,
          );
      if (originalId === undefined) return;
      this.#rememberAgentResponse(frame.text, originalId, frame.response_id);
      this.#transcripts.complete(
        `elevenlabs-agent-${originalId}`,
        'assistant',
        frame.text,
      );
    } else if (frame.type === 'error') {
      this.#fail('ElevenLabs conversation failed');
    }
  };

  #rememberAgentResponse(
    text: string,
    eventId: number,
    responseId?: string,
  ): void {
    const previous = this.#agentResponseRecords.get(eventId);
    const retainedResponseId = responseId ?? previous?.responseId;
    const textChanged = previous?.text !== text;
    if (previous && textChanged)
      this.#removeAlias(
        this.#agentResponseTextIds,
        this.#ambiguousAgentResponseTexts,
        previous.text,
        eventId,
      );
    if (
      previous?.responseId &&
      previous.responseId !== retainedResponseId &&
      this.#agentResponseIds.get(previous.responseId) === eventId
    )
      this.#agentResponseIds.delete(previous.responseId);
    this.#agentResponseRecords.set(eventId, {
      text,
      responseId: retainedResponseId,
    });
    if (textChanged)
      this.#addAlias(
        this.#agentResponseTextIds,
        this.#ambiguousAgentResponseTexts,
        text,
        eventId,
      );
    if (retainedResponseId)
      this.#agentResponseIds.set(retainedResponseId, eventId);
    this.#touchTranscript(`elevenlabs-agent-${eventId}`, eventId);
  }

  #addAlias(
    aliases: Map<string, Set<number>>,
    ambiguous: Set<string>,
    alias: string,
    eventId: number,
  ): void {
    const eventIds = aliases.get(alias) ?? new Set<number>();
    if (eventIds.size > 0 && !eventIds.has(eventId)) ambiguous.add(alias);
    eventIds.add(eventId);
    aliases.set(alias, eventIds);
  }

  #removeAlias(
    aliases: Map<string, Set<number>>,
    ambiguous: Set<string>,
    alias: string,
    eventId: number,
  ): void {
    const eventIds = aliases.get(alias);
    eventIds?.delete(eventId);
    if (eventIds?.size === 0) {
      aliases.delete(alias);
      ambiguous.delete(alias);
    }
  }

  #uniqueAlias(
    aliases: Map<string, Set<number>>,
    ambiguous: Set<string>,
    alias: string,
  ): number | undefined {
    if (ambiguous.has(alias)) return undefined;
    const eventIds = aliases.get(alias);
    return eventIds?.size === 1 ? eventIds.values().next().value : undefined;
  }

  #touchTranscript(id: string, eventId: number | undefined): void {
    this.#transcriptOrder.delete(id);
    this.#transcriptOrder.set(id, eventId);
    if (this.#transcriptOrder.size <= MAX_TRACKED_TRANSCRIPT_UTTERANCES) return;
    const oldestId = this.#transcriptOrder.keys().next().value;
    if (oldestId === undefined) return;
    const oldestEventId = this.#transcriptOrder.get(oldestId);
    this.#transcriptOrder.delete(oldestId);
    if (oldestEventId === undefined) return;
    const record = this.#agentResponseRecords.get(oldestEventId);
    if (!record) return;
    this.#agentResponseRecords.delete(oldestEventId);
    this.#removeAlias(
      this.#agentResponseTextIds,
      this.#ambiguousAgentResponseTexts,
      record.text,
      oldestEventId,
    );
    if (
      record.responseId &&
      this.#agentResponseIds.get(record.responseId) === oldestEventId
    )
      this.#agentResponseIds.delete(record.responseId);
  }

  #clearResponseCorrelations(): void {
    this.#agentResponseIds.clear();
    this.#agentResponseTextIds.clear();
    this.#ambiguousAgentResponseTexts.clear();
    this.#agentResponseRecords.clear();
    this.#transcriptOrder.clear();
  }

  #playAudio(encoded: string): void {
    const context = this.#context;
    const format = this.#outputFormat;
    if (!context || !format) return;
    const samples = decodeAudio(base64ToBytes(encoded), format.encoding);
    if (!samples.length) return;
    const buffer = context.createBuffer(1, samples.length, format.sampleRate);
    buffer.getChannelData(0).set(samples);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    if (this.#outputDestination) source.connect(this.#outputDestination);
    this.#playbackSources.add(source);
    source.onended = () => this.#playbackSources.delete(source);
    const start = Math.max(context.currentTime, this.#playbackTime);
    if (
      start - context.currentTime + buffer.duration >
      MAX_QUEUED_AUDIO_SECONDS
    ) {
      this.#playbackSources.delete(source);
      try {
        source.disconnect();
      } catch {
        /* Not connected after a rejected queue item. */
      }
      return;
    }
    source.start(start);
    this.#playbackTime = start + buffer.duration;
  }

  async #dispose(): Promise<void> {
    this.#ready = false;
    this.#muted = false;
    this.#clearResponseCorrelations();
    const socket = this.#socket;
    this.#socket = undefined;
    const listeners = this.#socketListeners;
    this.#socketListeners = undefined;
    if (socket && listeners?.socket === socket) {
      socket.removeEventListener('message', listeners.message);
      socket.removeEventListener('error', listeners.error);
      socket.removeEventListener('close', listeners.close);
    }
    if (socket) {
      try {
        socket.close();
      } catch {
        /* Browser close may reject an already retired socket. */
      }
    }
    for (const source of this.#playbackSources) {
      try {
        source.stop();
      } catch {
        /* Already ended. */
      }
    }
    this.#playbackSources.clear();
    const processor = this.#processor;
    if (processor) processor.onaudioprocess = null;
    this.#captureCallback = undefined;
    try {
      processor?.disconnect();
    } catch {
      /* Already disconnected. */
    }
    try {
      this.#source?.disconnect();
    } catch {
      /* Already disconnected. */
    }
    try {
      this.#gain?.disconnect();
    } catch {
      /* Already disconnected. */
    }
    try {
      this.#outputDestination?.disconnect();
    } catch {
      /* Already disconnected. */
    }
    this.#outputDestination = undefined;
    this.#processor = undefined;
    this.#source = undefined;
    this.#gain = undefined;
    for (const track of this.#stream?.getTracks() ?? []) {
      try {
        track.stop();
      } catch {
        /* Continue releasing the remaining microphone tracks. */
      }
    }
    this.#stream = undefined;
    const context = this.#context;
    this.#context = undefined;
    if (context) this.#notifyPlaybackState();
    this.#toolCalls.clear();
    this.#pendingTools.clear();
    this.#allowedToolNames.clear();
    this.#inputFormat = undefined;
    this.#outputFormat = undefined;
    context?.removeEventListener('statechange', this.#onContextStateChange);
    if (context && context.state !== 'closed') {
      try {
        await raceUntil(
          context.close(),
          Date.now() + CONTEXT_CLOSE_TIMEOUT_MS,
          undefined,
          'ElevenLabs audio cleanup timed out',
        ).catch(() => {});
      } catch {
        /* Context cleanup cannot expose browser or provider errors. */
      }
    }
  }

  async #open(
    socket: WebSocket,
    generation: number,
    signal: AbortSignal,
    deadline: number,
  ): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const done = (error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener('abort', aborted);
        socket.removeEventListener('open', opened);
        socket.removeEventListener('error', failed);
        if (error) reject(error);
        else resolve();
      };
      const opened = () => {
        if (generation !== this.#generation || this.#socket !== socket)
          done(
            new RealtimeVoiceError(
              'CONNECT_SUPERSEDED',
              'Connection was stopped',
            ),
          );
        else done();
      };
      const failed = () => {
        done(
          new RealtimeVoiceError(
            'CONNECTION_FAILED',
            'ElevenLabs connection failed',
          ),
        );
      };
      const aborted = () =>
        done(
          new RealtimeVoiceError('CONNECTION_FAILED', 'Connection was stopped'),
        );
      const timer = setTimeout(
        () =>
          done(
            new RealtimeVoiceError('CONNECTION_FAILED', 'Connection timed out'),
          ),
        remainingMs(deadline),
      );
      socket.addEventListener('open', opened, { once: true });
      socket.addEventListener('error', failed, { once: true });
      signal.addEventListener('abort', aborted, { once: true });
      if (generation !== this.#generation || signal.aborted)
        done(
          new RealtimeVoiceError(
            'CONNECT_SUPERSEDED',
            'ElevenLabs connection was superseded',
          ),
        );
    });
  }

  async #waitForMetadata(
    socket: WebSocket,
    generation: number,
    signal: AbortSignal,
    deadline: number,
  ): Promise<{ input: AudioFormat; output: AudioFormat }> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () =>
          finish(
            new RealtimeVoiceError(
              'CONNECTION_FAILED',
              'ElevenLabs conversation setup timed out',
            ),
          ),
        remainingMs(deadline),
      );
      const onMessage = (event: MessageEvent) => {
        if (
          socket !== this.#socket ||
          generation !== this.#generation ||
          signal.aborted ||
          typeof event.data !== 'string'
        )
          return;
        const frame = parseFrame(event.data);
        if (frame?.type === 'error') {
          finish(
            new RealtimeVoiceError(
              'CONNECTION_FAILED',
              'ElevenLabs conversation failed',
            ),
          );
          return;
        }
        if (frame?.type !== 'metadata') return;
        try {
          finish(undefined, {
            input: parseAudioFormat(frame.user_input_audio_format),
            output: parseAudioFormat(frame.agent_output_audio_format),
          });
        } catch {
          finish(
            new RealtimeVoiceError(
              'CONNECTION_FAILED',
              'Unsupported ElevenLabs conversation audio format',
            ),
          );
        }
      };
      const aborted = () =>
        finish(
          new RealtimeVoiceError('CONNECTION_FAILED', 'Connection was stopped'),
        );
      const finish = (
        error?: Error,
        value?: { input: AudioFormat; output: AudioFormat },
      ) => {
        clearTimeout(timer);
        socket.removeEventListener('message', onMessage);
        signal.removeEventListener('abort', aborted);
        if (error) reject(error);
        else if (value) resolve(value);
      };
      socket.addEventListener('message', onMessage);
      signal.addEventListener('abort', aborted, { once: true });
      if (
        socket.readyState !== WebSocket.OPEN ||
        generation !== this.#generation
      )
        finish(
          new RealtimeVoiceError(
            'CONNECTION_FAILED',
            'ElevenLabs conversation closed during setup',
          ),
        );
    });
  }

  #onContextStateChange = (event: Event): void => {
    if (event.currentTarget === this.#context) this.#notifyPlaybackState();
  };
  #notifyPlaybackState(): void {
    for (const handler of [...this.#playbackHandlers]) {
      try {
        handler();
      } catch {
        /* Observers cannot interrupt audio recovery. */
      }
    }
  }
  #onSocketError = (): void => {
    if (this.#ready) this.#fail('WebSocket connection failed');
    else this.#abort?.abort();
  };
  #onSocketClose = (): void => {
    if (this.#ready) this.#fail('ElevenLabs conversation disconnected');
    else this.#abort?.abort();
  };
  #fail(message: string): void {
    if (!this.#ready) return;
    const failedGeneration = ++this.#generation;
    this.#abort?.abort();
    this.#abort = undefined;
    this.#ready = false;
    void this.#dispose().catch(() => {});
    if (failedGeneration !== this.#generation) return;
    this.#emit({
      type: 'error',
      error: new RealtimeVoiceError('CONNECTION_FAILED', message),
    });
    if (failedGeneration === this.#generation) this.#emitState('error');
  }
  #send(value: unknown): boolean {
    const socket = this.#socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    try {
      socket.send(JSON.stringify(value));
      return true;
    } catch {
      this.#fail('Conversation send failed');
      return false;
    }
  }
  #ownsMessage(
    socket: WebSocket,
    generation: number,
    attempt: AbortController,
  ): boolean {
    return (
      this.#socket === socket && this.#isAttemptCurrent(generation, attempt)
    );
  }
  #ownsAttempt(generation: number, attempt: AbortController): boolean {
    return generation === this.#generation && this.#abort === attempt;
  }
  #isAttemptCurrent(generation: number, attempt: AbortController): boolean {
    return this.#ownsAttempt(generation, attempt) && !attempt.signal.aborted;
  }
  #assertCurrent(generation: number, attempt: AbortController): void {
    if (!this.#isAttemptCurrent(generation, attempt))
      throw new RealtimeVoiceError(
        'CONNECT_SUPERSEDED',
        'ElevenLabs connection was superseded',
      );
  }
  #emit(
    event: RealtimeAdapterEvent,
    isCurrent: () => boolean = () => true,
  ): void {
    for (const handler of [...this.#handlers]) {
      if (!isCurrent()) return;
      try {
        handler(event);
      } catch {
        /* Consumers cannot interrupt provider cleanup. */
      }
    }
  }
  #emitState(state: VoiceSessionState): void {
    this.#emit({ type: 'state', state });
  }
}

type AudioEncoding = 'pcm' | 'ulaw';
interface AudioFormat {
  readonly encoding: AudioEncoding;
  readonly sampleRate: number;
}

function parseAudioFormat(value: unknown): AudioFormat {
  if (typeof value !== 'string') throw new Error('format');
  const match = /^(pcm|ulaw)_(8000|16000|22050|24000|44100|48000)$/.exec(value);
  if (!match) throw new Error('format');
  return {
    encoding: match[1] === 'ulaw' ? 'ulaw' : 'pcm',
    sampleRate: Number(match[2]),
  };
}
function resample(
  input: Float32Array,
  fromRate: number,
  toRate: number,
): Float32Array {
  if (fromRate === toRate) return input;
  const length = Math.floor((input.length * toRate) / fromRate);
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const position = (i * fromRate) / toRate;
    const lower = Math.floor(position);
    const upper = Math.min(input.length - 1, lower + 1);
    const fraction = position - lower;
    const first = input[lower] ?? 0;
    const second = input[upper] ?? first;
    out[i] = first + (second - first) * fraction;
  }
  return out;
}
function encodePcm(samples: Float32Array, encoding: AudioEncoding): Uint8Array {
  const out = new Uint8Array(samples.length * (encoding === 'pcm' ? 2 : 1));
  const view = new DataView(out.buffer);
  for (let i = 0; i < samples.length; i++) {
    const sample = Math.max(-1, Math.min(1, samples[i] ?? 0));
    if (encoding === 'pcm')
      view.setInt16(i * 2, sample < 0 ? sample * 32768 : sample * 32767, true);
    else out[i] = linearToMuLaw(sample);
  }
  return out;
}
function decodeAudio(bytes: Uint8Array, encoding: AudioEncoding): Float32Array {
  const length =
    encoding === 'pcm' ? Math.floor(bytes.length / 2) : bytes.length;
  const out = new Float32Array(length);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < length; i++)
    out[i] =
      encoding === 'pcm'
        ? view.getInt16(i * 2, true) / 32768
        : muLawToLinear(bytes[i] ?? 255);
  return out;
}
function linearToMuLaw(sample: number): number {
  const BIAS = 0x84;
  let value = Math.max(-1, Math.min(1, sample)) * 32768;
  const sign = value < 0 ? 0x80 : 0;
  if (value < 0) value = -value;
  value = Math.min(value, 32635) + BIAS;
  let exponent = 7;
  for (let mask = 0x4000; exponent > 0 && (value & mask) === 0; mask >>= 1)
    exponent--;
  return ~(sign | (exponent << 4) | ((value >> (exponent + 3)) & 0x0f)) & 0xff;
}
function muLawToLinear(byte: number): number {
  const value = ~byte & 0xff;
  const magnitude = (((value & 0x0f) << 3) + 0x84) << ((value & 0x70) >> 4);
  return (value & 0x80 ? 0x84 - magnitude : magnitude - 0x84) / 32768;
}
function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}
function safeError(_error: unknown): RealtimeVoiceError {
  return new RealtimeVoiceError(
    'CONNECTION_FAILED',
    'ElevenLabs connection failed',
  );
}

function remainingMs(deadline: number): number {
  return Math.max(0, deadline - Date.now());
}

function raceUntil<T>(
  operation: Promise<T>,
  deadline: number,
  signal: AbortSignal | undefined,
  timeoutMessage: string,
): Promise<T> {
  const handledOperation = Promise.resolve(operation);
  void handledOperation.catch(() => {});
  if (signal?.aborted)
    return Promise.reject(
      new RealtimeVoiceError('CONNECT_SUPERSEDED', 'Connection was stopped'),
    );
  const remaining = remainingMs(deadline);
  if (remaining === 0)
    return Promise.reject(
      new RealtimeVoiceError('CONNECTION_FAILED', timeoutMessage),
    );
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (error?: RealtimeVoiceError, value?: T): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', aborted);
      if (error) reject(error);
      else resolve(value as T);
    };
    const aborted = (): void =>
      finish(
        new RealtimeVoiceError('CONNECT_SUPERSEDED', 'Connection was stopped'),
      );
    const timer = setTimeout(
      () => finish(new RealtimeVoiceError('CONNECTION_FAILED', timeoutMessage)),
      remaining,
    );
    signal?.addEventListener('abort', aborted, { once: true });
    handledOperation.then(
      (value) => finish(undefined, value),
      () => finish(new RealtimeVoiceError('CONNECTION_FAILED', timeoutMessage)),
    );
  });
}

function stopTracks(stream: MediaStream): void {
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      /* Continue releasing the remaining microphone tracks. */
    }
  }
}
