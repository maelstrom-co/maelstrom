export interface PCMPlaybackOptions {
  readonly stream: ReadableStream<Uint8Array>;
  readonly createAudioContext?: () => AudioContext;
  readonly audioContext?: AudioContext;
  readonly isCurrent?: () => boolean;
}

export interface PCMPlayback {
  /** Settles after stream completion and every queued source ends, or Stop. */
  readonly done: Promise<void>;
  stop(): void;
}

/** Incrementally schedules mono signed 16-bit little-endian 24 kHz samples. */
export function createPCMPlayback({
  stream,
  createAudioContext = () => new AudioContext(),
  audioContext,
  isCurrent = () => true,
}: PCMPlaybackOptions): PCMPlayback {
  const context = audioContext ?? createAudioContext();
  const reader = stream.getReader();
  const sources = new Set<AudioBufferSourceNode>();
  let stopped = false;
  let streamComplete = false;
  let contextClosed = false;
  let resolveDone!: () => void;
  let rejectDone!: (error: unknown) => void;
  let nextStart = context.currentTime;
  const done = new Promise<void>((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });
  const closeContext = () => {
    if (contextClosed) return;
    contextClosed = true;
    void context.close().catch(() => undefined);
  };
  const finishIfDrained = () => {
    if (!streamComplete || sources.size !== 0) return;
    closeContext();
    resolveDone();
  };
  const silence = () => {
    void reader.cancel().catch(() => undefined);
    for (const source of sources) {
      try {
        source.stop();
      } catch {
        /* Already ended. */
      }
      source.disconnect();
    }
    sources.clear();
    closeContext();
  };
  const stop = () => {
    if (stopped) return;
    stopped = true;
    silence();
    resolveDone();
  };
  void (async () => {
    try {
      while (true) {
        const { done: complete, value } = await reader.read();
        if (stopped) return;
        if (complete) {
          streamComplete = true;
          finishIfDrained();
          return;
        }
        if (!isCurrent()) {
          stop();
          return;
        }
        if (value.byteLength % 2 !== 0)
          throw new Error('Invalid PCM sample boundary.');
        if (value.byteLength === 0) continue;
        const sampleCount = value.byteLength / 2;
        const buffer = context.createBuffer(1, sampleCount, 24000);
        const channel = buffer.getChannelData(0);
        const view = new DataView(
          value.buffer,
          value.byteOffset,
          value.byteLength,
        );
        for (let index = 0; index < sampleCount; index += 1) {
          channel[index] = view.getInt16(index * 2, true) / 32768;
        }
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.connect(context.destination);
        sources.add(source);
        source.onended = () => {
          sources.delete(source);
          source.disconnect();
          finishIfDrained();
        };
        nextStart = Math.max(nextStart, context.currentTime);
        source.start(nextStart);
        nextStart += buffer.duration;
      }
    } catch (error) {
      if (stopped) return;
      stopped = true;
      silence();
      rejectDone(error);
    }
  })();
  return { done, stop };
}
