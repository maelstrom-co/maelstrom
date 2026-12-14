import { describe, expect, it, vi } from 'vitest';

import { createPCMPlayback } from './pcm-playback';

function fakeAudioContext() {
  const sources: {
    started: boolean;
    stopped: boolean;
    onended: (() => void) | null;
  }[] = [];
  const context = {
    currentTime: 0,
    destination: {},
    createBuffer: (_channels: number, length: number, sampleRate: number) => ({
      duration: length / sampleRate,
      getChannelData: () => new Float32Array(length),
    }),
    createBufferSource: () => {
      const source = {
        buffer: null as unknown,
        onended: null as (() => void) | null,
        started: false,
        stopped: false,
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn(() => {
          source.started = true;
        }),
        stop: vi.fn(() => {
          source.stopped = true;
        }),
      };
      sources.push(source);
      return source;
    },
    close: vi.fn(async () => undefined),
  };
  return { context: context as unknown as AudioContext, sources };
}

describe('createPCMPlayback', () => {
  it('schedules incremental little-endian samples and Stop silences queued audio', async () => {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({
      start(value) {
        controller = value;
      },
    });
    const { context, sources } = fakeAudioContext();
    const playback = createPCMPlayback({
      stream,
      createAudioContext: () => context,
    });
    controller.enqueue(new Uint8Array([0, 64, 0, 128]));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sources).toHaveLength(1);
    expect(sources[0]?.started).toBe(true);
    playback.stop();
    expect(sources[0]?.stopped).toBe(true);
    expect(context.close).toHaveBeenCalledOnce();
  });

  it('rejects malformed partial PCM rather than silently accepting it', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1]));
      },
    });
    const { context } = fakeAudioContext();
    const playback = createPCMPlayback({
      stream,
      createAudioContext: () => context,
    });
    await expect(playback.done).rejects.toThrow(/sample boundary/i);
  });
});
