import { describe, expect, it } from 'vitest';

import { synthesizeSpeech, type SpeechFrame } from './index.js';

const options = (
  transport: (emit: (frame: SpeechFrame) => void) => Promise<void>,
) => ({
  text: 'hello',
  model: 'eleven_v4' as const,
  voiceId: 'voice',
  transport: async (_request: unknown, emit: (frame: SpeechFrame) => void) =>
    transport(emit),
});

describe('synthesizeSpeech public contract', () => {
  it('streams decoded bytes with immutable format metadata after completion', async () => {
    const stream = await synthesizeSpeech(
      options(async (emit) => {
        emit({ type: 'audio', audio: new Uint8Array([1, 2, 3]) });
        emit({ type: 'completed' });
      }),
    );
    expect(stream.metadata).toEqual({
      encoding: 's16le',
      sampleRateHz: 24000,
      channels: 1,
    });
    expect(Object.isFrozen(stream.metadata)).toBe(true);
    expect(Object.getOwnPropertyDescriptor(stream, 'metadata')).toMatchObject({
      writable: false,
      configurable: false,
    });
    expect([
      ...new Uint8Array(await new Response(stream).arrayBuffer()),
    ]).toEqual([1, 2, 3]);
  });

  it('rejects failures before stream start', async () => {
    await expect(
      synthesizeSpeech(
        options(async () => {
          throw new Error('setup');
        }),
      ),
    ).rejects.toThrow('setup');
  });

  it('errors after bytes already observed by the reader', async () => {
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    const stream = await synthesizeSpeech(
      options(async (emit) => {
        emit({ type: 'audio', audio: new Uint8Array([7]) });
        await barrier;
        throw new Error('partial');
      }),
    );
    const reader = stream.getReader();
    expect((await reader.read()).value).toEqual(new Uint8Array([7]));
    release();
    await expect(reader.read()).rejects.toThrow('partial');
  });

  it('propagates abort, settles pending reads and removes the listener', async () => {
    const abort = new AbortController();
    let hostSignal: AbortSignal | undefined;
    const stream = await synthesizeSpeech({
      ...options(async () => new Promise<void>(() => {})),
      signal: abort.signal,
      transport: async (request, emit) => {
        hostSignal = request.signal;
        emit({ type: 'audio', audio: new Uint8Array([9]) });
        await new Promise<void>(() => {});
      },
    });
    const reader = stream.getReader();
    expect((await reader.read()).value).toEqual(new Uint8Array([9]));
    const pending = reader.read();
    abort.abort(new Error('cancelled'));
    expect(hostSignal).toBe(abort.signal);
    await expect(pending).rejects.toThrow('cancelled');
  });

  it('rejects a transport that resolves without a completion frame', async () => {
    await expect(synthesizeSpeech(options(async () => {}))).rejects.toThrow(
      'without completion',
    );
  });

  it('errors an active stream when the transport resolves without completion', async () => {
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    const stream = await synthesizeSpeech(
      options(async (emit) => {
        emit({ type: 'audio', audio: new Uint8Array([5]) });
        await barrier;
      }),
    );
    const reader = stream.getReader();
    expect((await reader.read()).value).toEqual(new Uint8Array([5]));
    release();
    await expect(reader.read()).rejects.toThrow('without completion');
  });

  it('treats undefined pre-start rejection as failure', async () => {
    await expect(
      synthesizeSpeech({
        ...options(async () => {}),
        transport: () => Promise.reject(undefined),
      }),
    ).rejects.toThrow();
  });

  it('treats undefined post-start rejection as failure', async () => {
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    const stream = await synthesizeSpeech({
      ...options(async () => {}),
      transport: async (_request, emit) => {
        emit({ type: 'audio', audio: new Uint8Array([6]) });
        await barrier;
        throw undefined;
      },
    });
    const reader = stream.getReader();
    expect((await reader.read()).value).toEqual(new Uint8Array([6]));
    release();
    await expect(reader.read()).rejects.toThrow();
  });

  it('settles setup and cleans the signal listener after a synchronous throw', async () => {
    const signal = new AbortController().signal;
    let listeners = 0;
    const add = signal.addEventListener.bind(signal);
    const remove = signal.removeEventListener.bind(signal);
    signal.addEventListener = ((
      type: string,
      callback: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions,
    ) => {
      if (type === 'abort') listeners++;
      add(type, callback, options);
    }) as typeof signal.addEventListener;
    signal.removeEventListener = ((
      type: string,
      callback: EventListenerOrEventListenerObject,
      options?: boolean | EventListenerOptions,
    ) => {
      if (type === 'abort') listeners--;
      remove(type, callback, options);
    }) as typeof signal.removeEventListener;
    await expect(
      synthesizeSpeech({
        ...options(async () => {}),
        signal,
        transport: () => {
          throw new Error('sync setup');
        },
      }),
    ).rejects.toThrow('sync setup');
    expect(listeners).toBe(0);
  });

  it('errors a started stream and removes its listener after a synchronous throw', async () => {
    const signal = new AbortController().signal;
    let listeners = 0;
    const add = signal.addEventListener.bind(signal);
    const remove = signal.removeEventListener.bind(signal);
    signal.addEventListener = ((
      type: string,
      callback: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions,
    ) => {
      if (type === 'abort') listeners++;
      add(type, callback, options);
    }) as typeof signal.addEventListener;
    signal.removeEventListener = ((
      type: string,
      callback: EventListenerOrEventListenerObject,
      options?: boolean | EventListenerOptions,
    ) => {
      if (type === 'abort') listeners--;
      remove(type, callback, options);
    }) as typeof signal.removeEventListener;
    const stream = await synthesizeSpeech({
      ...options(async () => {}),
      signal,
      transport: (_request, emit) => {
        emit({ type: 'audio', audio: new Uint8Array([8]) });
        throw new Error('sync partial');
      },
    });
    expect(listeners).toBe(0);
    const reader = stream.getReader();
    await expect(reader.read()).rejects.toThrow('sync partial');
  });

  it('ignores host frames after reader cancellation while allowing host completion', async () => {
    let emitFrame!: (frame: SpeechFrame) => void;
    let releaseHost!: () => void;
    const hostBarrier = new Promise<void>((resolve) => {
      releaseHost = resolve;
    });
    let markHostComplete!: () => void;
    const hostCompletion = new Promise<void>((resolve) => {
      markHostComplete = resolve;
    });
    const stream = await synthesizeSpeech(
      options(async (emit) => {
        emitFrame = emit;
        emit({ type: 'audio', audio: new Uint8Array([3]) });
        await hostBarrier;
        markHostComplete();
      }),
    );
    const reader = stream.getReader();
    expect((await reader.read()).value).toEqual(new Uint8Array([3]));
    await reader.cancel();

    expect(() => emitFrame({ type: 'completed' })).not.toThrow();
    releaseHost();
    await hostCompletion;
  });

  it('does not close a consumer-canceled stream when transport settles later', async () => {
    let finish!: () => void;
    const delayed = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const stream = await synthesizeSpeech(
      options(async (emit) => {
        emit({ type: 'audio', audio: new Uint8Array([3]) });
        emit({ type: 'completed' });
        await delayed;
      }),
    );
    const reader = stream.getReader();
    expect((await reader.read()).value).toEqual(new Uint8Array([3]));
    await reader.cancel();
    finish();
    await Promise.resolve();
    await Promise.resolve();
  });

  it('rejects duplicate completion frames', async () => {
    const stream = await synthesizeSpeech(
      options(async (emit) => {
        emit({ type: 'audio', audio: new Uint8Array([4]) });
        emit({ type: 'completed' });
        emit({ type: 'completed' });
      }),
    );
    const reader = stream.getReader();
    await expect(reader.read()).rejects.toThrow(
      'Invalid speech frame after terminal',
    );
  });
});
