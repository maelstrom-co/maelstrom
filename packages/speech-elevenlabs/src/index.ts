/** Immutable description of the decoded PCM bytes returned by synthesis. */
export const speechPcmMetadata = Object.freeze({
  /** PCM uses signed 16-bit little-endian samples. */
  encoding: 's16le' as const,
  /** Number of samples per second. */
  sampleRateHz: 24000 as const,
  /** Number of interleaved audio channels. */
  channels: 1 as const,
});
/** Decoded audio from the host transport. */
export type SpeechAudioFrame = {
  /** Identifies decoded audio payload. */
  readonly type: 'audio';
  /** Decoded little-endian PCM bytes. */
  readonly audio: Uint8Array;
};
/** Successful generation terminal marker; transport must then settle cleanly. */
export type SpeechCompletedFrame = {
  /** Marks successful generation completion. */
  readonly type: 'completed';
};
/** Failed generation terminal marker. */
export type SpeechErrorFrame = {
  /** Identifies a failed generation. */
  readonly type: 'error';
  /** Failure to surface to the stream consumer. */
  readonly error: Error;
};
/** The frames accepted from a speech transport. */
export type SpeechFrame =
  | SpeechAudioFrame
  | SpeechCompletedFrame
  | SpeechErrorFrame;
/** Input required by the host transport. */
export type SpeechTransportRequest = {
  /** Complete text to synthesize. */
  readonly text: string;
  /** Explicit v4 generation model. */
  readonly model: 'eleven_v4' | 'eleven_v4_turbo';
  /** Caller-selected voice identifier; host policy determines availability. */
  readonly voiceId: string;
  /** Optional cancellation signal, forwarded to the host transport. */
  readonly signal?: AbortSignal;
};
/**
 * Host-owned generation transport. Successful startup is established by the first
 * valid audio or completed frame; an error frame rejects {@link synthesizeSpeech}
 * before startup. An error after startup errors the returned stream. `emit` throws
 * for error frames and invalid/late frames, so transports should not leak that
 * exception as vendor detail. The optional request signal aborts host work; canceling
 * the returned stream only stops its reader and does not abort the transport.
 */
export type SpeechTransport = (
  request: SpeechTransportRequest,
  emit: (frame: SpeechFrame) => void,
) => Promise<void>;
/** Decoded PCM stream; completion marks generation, not playback, completion. */
export type SpeechStream = ReadableStream<Uint8Array> & {
  /** Format metadata for all bytes in this stream. */
  readonly metadata: typeof speechPcmMetadata;
};
/** Options for {@link synthesizeSpeech}. */
export type SynthesizeSpeechOptions = SpeechTransportRequest & {
  /** Host-provided generator; no vendor transport is selected by this package. */
  readonly transport: SpeechTransport;
};

/**
 * Starts host-transported speech synthesis and returns caller-owned decoded PCM.
 * Rejects before startup if transport setup fails or emits an error/invalid frame.
 * Failures after startup error the stream reader. A caller AbortSignal is forwarded
 * to the transport; canceling a stream reader does not abort host-side generation.
 */
export async function synthesizeSpeech(
  options: SynthesizeSpeechOptions,
): Promise<SpeechStream> {
  const { transport, ...request } = options;
  if (request.signal?.aborted)
    throw request.signal.reason ?? new DOMException('Aborted', 'AbortError');

  type State = 'active' | 'succeeded' | 'failed' | 'canceled';
  let state: State = 'active';
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let resolveStart!: () => void;
  let rejectStart!: (error: unknown) => void;
  let startSettled = false;
  let terminalFrame = false;
  let hasFailure = false;
  let failure: unknown;
  let listener: (() => void) | undefined;
  const chunks: Uint8Array[] = [];
  const started = new Promise<void>((resolve, reject) => {
    resolveStart = resolve;
    rejectStart = reject;
  });
  const settleStart = (error?: unknown) => {
    if (startSettled) return;
    startSettled = true;
    if (error === undefined) resolveStart();
    else rejectStart(normalizeFailure(error));
  };
  const stream = new ReadableStream<Uint8Array>({
    start(value) {
      controller = value;
    },
    pull() {
      flush();
    },
    cancel() {
      if (state === 'active' || state === 'succeeded') state = 'canceled';
      cleanup();
    },
  });
  function normalizeFailure(error: unknown): Error {
    return error instanceof Error
      ? error
      : new Error(
          error === undefined ? 'Speech transport failed' : String(error),
        );
  }
  function cleanup() {
    if (listener) request.signal?.removeEventListener('abort', listener);
    listener = undefined;
  }
  function fail(error: unknown) {
    if (state !== 'active') return;
    state = 'failed';
    hasFailure = true;
    failure = normalizeFailure(error);
    cleanup();
    settleStart(failure);
    flush();
  }
  function flush() {
    if (state === 'canceled') return;
    while (
      chunks.length > 0 &&
      controller.desiredSize !== null &&
      controller.desiredSize > 0
    ) {
      const chunk = chunks.shift();
      if (chunk) controller.enqueue(chunk);
    }
    if (chunks.length === 0 && state === 'failed') {
      controller.error(
        hasFailure ? failure : new Error('Speech transport failed'),
      );
    } else if (chunks.length === 0 && state === 'succeeded') {
      controller.close();
    }
  }
  listener = () => {
    fail(request.signal?.reason ?? new DOMException('Aborted', 'AbortError'));
  };
  request.signal?.addEventListener('abort', listener, { once: true });
  if (request.signal?.aborted) listener();

  if (state === 'active') {
    let run: Promise<void>;
    const emit = (frame: SpeechFrame) => {
      if (state === 'canceled') return;
      if (state !== 'active' || terminalFrame) {
        const error = new Error('Invalid speech frame after terminal');
        fail(error);
        throw error;
      }
      if (frame.type === 'audio') {
        if (!(frame.audio instanceof Uint8Array)) {
          const error = new TypeError('Audio frame must contain Uint8Array');
          fail(error);
          throw error;
        }
        chunks.push(frame.audio.slice());
        settleStart();
        flush();
        return;
      }
      if (frame.type === 'error') {
        terminalFrame = true;
        const error = normalizeFailure(frame.error);
        fail(error);
        throw error;
      }
      if (frame.type !== 'completed') {
        const error = new TypeError('Invalid speech frame');
        fail(error);
        throw error;
      }
      terminalFrame = true;
      settleStart();
    };
    try {
      run = transport({ ...request }, emit);
    } catch (error) {
      fail(error);
      run = Promise.resolve();
    }
    void Promise.resolve(run).then(
      () => {
        if (state !== 'active') return;
        if (!terminalFrame) {
          fail(new Error('Speech transport ended without completion'));
          return;
        }
        state = 'succeeded';
        cleanup();
        settleStart();
        flush();
      },
      (error: unknown) => {
        fail(error);
      },
    );
  }
  await started;
  const result = stream as SpeechStream;
  Object.defineProperty(result, 'metadata', {
    value: speechPcmMetadata,
    enumerable: true,
    writable: false,
    configurable: false,
  });
  return result;
}
