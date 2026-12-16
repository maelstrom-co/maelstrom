import { describe, expect, it, mock, spyOn } from 'bun:test';

import type {
  CloudConnector,
  CloudVoiceEvent,
  CloudVoiceEventHandler,
  CloudVoiceHistoryEntry,
} from '@maelstrom-co/client';
import type { CreateBrowserVadOptions } from '@maelstrom-co/realtime-vad';
import FakeTimers from '@sinonjs/fake-timers';

let vadOptions: CreateBrowserVadOptions | undefined;
let vadStartupError: Error | undefined;
let vadStartup: Promise<{ destroy: () => Promise<void> }> | undefined;
let vadMicEnabledOnStart: boolean | undefined;
mock.module('@maelstrom-co/realtime-vad', () => ({
  resolveBrowserVadConfig: (value: unknown) =>
    value === false
      ? { enabled: false }
      : {
          enabled: true,
          assetBaseUrl: '/vad-web/',
          preRollMs: 250,
          providerOptions: {},
        },
  createBrowserVad: async (options: CreateBrowserVadOptions) => {
    vadOptions = options;
    vadMicEnabledOnStart = options.stream.getAudioTracks()[0]?.enabled;
    if (vadStartupError) throw vadStartupError;
    if (vadStartup) return vadStartup;
    return { destroy: async () => {} };
  },
}));

import { CloudVoiceAdapter } from './cloud-voice-adapter.js';

class FakeTrack {
  enabled = false;
  stopped = false;
  stop(): void {
    this.stopped = true;
  }
}
class FakeStream {
  readonly track = new FakeTrack();
  getTracks(): FakeTrack[] {
    return [this.track];
  }
  getAudioTracks(): FakeTrack[] {
    return [this.track];
  }
}
class FakePeer {
  connectionState = 'new';
  iceGatheringState = 'complete';
  ontrack: ((event: { streams: FakeStream[] }) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  tracks: FakeTrack[] = [];
  closed = false;
  addTrack(track: FakeTrack): void {
    this.tracks.push(track);
  }
  async createOffer(): Promise<RTCSessionDescriptionInit> {
    return { type: 'offer', sdp: 'offer-sdp' };
  }
  async setLocalDescription(): Promise<void> {}
  async setRemoteDescription(): Promise<void> {
    this.connectionState = 'connected';
    this.onconnectionstatechange?.();
  }
  async getStats(): Promise<RTCStatsReport> {
    return new Map() as unknown as RTCStatsReport;
  }
  close(): void {
    this.closed = true;
  }
}

function setup(
  getStream: () => Promise<FakeStream> = async () => new FakeStream(),
  rejectOffer = false,
  options: { readonly vad?: boolean } = { vad: false },
  rtcReadyOnAnswer = true,
  activationError = false,
  initialHistory?: readonly CloudVoiceHistoryEntry[],
) {
  let listener: CloudVoiceEventHandler | undefined;
  const sent: string[] = [];
  const wireOrder: string[] = [];
  let currentAttempt = '';
  let offerSentResolve!: () => void;
  const offerSent = new Promise<void>((resolve) => {
    offerSentResolve = resolve;
  });
  let lastStream: FakeStream | undefined;
  const interruptions: string[] = [];
  let nextAudioPlay: () => Promise<void> = async () => {};
  const connector = {
    subscribeVoice: (handler: CloudVoiceEventHandler) => {
      listener = handler;
      return () => {
        listener = undefined;
      };
    },
    activateVoice: (attemptId: string) => {
      wireOrder.push('activate');
      if (activationError) throw new Error('Activation rejected synchronously');
      currentAttempt = attemptId;
      queueMicrotask(() => {
        const connectionId = 'c';
        listener?.({
          type: 'runtime.voice.history',
          connectionId,
          attemptId,
          entries: initialHistory ?? [
            {
              id: 'h1',
              role: 'assistant',
              text: 'uncertain',
              delivery: 'uncertain',
            },
            {
              id: 'h2',
              role: 'user',
              text: 'hello',
              delivery: 'complete',
              modality: 'speech',
            },
          ],
        });
      });
    },
    sendVoiceOffer: async (attemptId: string, sdp: string) => {
      wireOrder.push('offer');
      offerSentResolve();
      sent.push(sdp);
      if (lastStream?.track.enabled !== false)
        throw new Error('Microphone was not disabled during offer');
      if (rejectOffer) throw new Error('SDP rejected');
      queueMicrotask(() =>
        listener?.({
          type: 'runtime.voice.ready',
          connectionId: 'c',
          attemptId,
        }),
      );
      return 'answer-sdp';
    },
    interruptVoice: (_attemptId: string, interruptionId: string) =>
      interruptions.push(interruptionId),
    stopVoice: () => {},
    completeVoiceTool: (...args: unknown[]) => {
      sent.push(JSON.stringify(args));
    },
  } as unknown as CloudConnector;
  let peer: FakePeer | undefined;
  class FakePeerConnection extends FakePeer {
    constructor() {
      super();
      peer = this;
      if (!rtcReadyOnAnswer) {
        this.setRemoteDescription = async () => {
          this.connectionState = 'connecting';
        };
      }
    }
  }
  Object.defineProperty(globalThis, 'RTCPeerConnection', {
    configurable: true,
    value: FakePeerConnection,
  });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      mediaDevices: {
        getUserMedia: async () => {
          const stream = await getStream();
          lastStream = stream;
          return stream;
        },
      },
    },
  });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createElement: () => {
        const audio = {
          autoplay: false,
          muted: false,
          srcObject: null as FakeStream | null,
          play: nextAudioPlay,
          pause: () => {},
        };
        nextAudioPlay = async () => {};
        audios.push(audio);
        return audio;
      },
    },
  });
  const audios: Array<{
    autoplay: boolean;
    muted: boolean;
    srcObject: FakeStream | null;
    play: () => Promise<void>;
    pause: () => void;
  }> = [];
  vadOptions = undefined;
  vadStartupError = undefined;
  vadStartup = undefined;
  vadMicEnabledOnStart = undefined;
  return {
    adapter: new CloudVoiceAdapter(connector, options),
    getPeer: () => peer as FakePeer,
    getStream,
    sent,
    interruptions,
    audios,
    setNextAudioPlay: (play: () => Promise<void>) => {
      nextAudioPlay = play;
    },
    wireOrder,
    offerSent,
    connectRtc: () => {
      const current = peer as FakePeer;
      current.connectionState = 'connected';
      current.onconnectionstatechange?.();
    },
    getLastStream: () => lastStream,
    emitOutput: (
      outputId: string,
      afterInterruptionId?: string,
      afterSpeechId?: string,
    ) =>
      listener?.({
        type: 'runtime.voice.output_started',
        connectionId: 'c',
        attemptId: currentAttempt,
        outputId,
        ...(afterInterruptionId === undefined ? {} : { afterInterruptionId }),
        ...(afterSpeechId === undefined ? {} : { afterSpeechId }),
      }),
    emitSpeechEnded: (speechId: string) =>
      listener?.({
        type: 'runtime.voice.speech_ended',
        connectionId: 'c',
        attemptId: currentAttempt,
        speechId,
      }),
    emit: (
      event: Omit<
        Extract<CloudVoiceEvent, { type: 'runtime.voice.tool_call' }>,
        'type' | 'attemptId' | 'connectionId'
      >,
    ) =>
      listener?.({
        ...event,
        type: 'runtime.voice.tool_call',
        connectionId: 'c',
        attemptId: currentAttempt,
      }),
    emitHistory: (
      entries: Extract<
        CloudVoiceEvent,
        { type: 'runtime.voice.history' }
      >['entries'],
    ) =>
      listener?.({
        type: 'runtime.voice.history',
        connectionId: 'c',
        attemptId: currentAttempt,
        entries,
      }),
  };
}

describe('CloudVoiceAdapter', () => {
  it('activates explicitly, waits for ready and canonical history before enabling mic, then exchanges server SDP', async () => {
    const { adapter, getPeer, sent, emitHistory, wireOrder } = setup();
    const events: unknown[] = [];
    const observations: unknown[] = [];
    const diagnostics: unknown[] = [];
    adapter.on((event) => events.push(event));
    adapter.observations.subscribe((event) => observations.push(event));
    adapter.diagnostics?.subscribe((event) => diagnostics.push(event));
    await adapter.connect({ tools: [], instructions: '' });
    expect(sent).toEqual(['offer-sdp']);
    expect(wireOrder).toEqual(['activate', 'offer']);
    expect(getPeer().tracks).toHaveLength(1);
    expect(getPeer().tracks[0]?.enabled).toBe(true);
    expect(events).not.toContainEqual({
      type: 'transcript',
      role: 'user',
      text: 'hello',
      final: true,
    });
    expect(events).not.toContainEqual({
      type: 'transcript',
      role: 'assistant',
      text: 'uncertain',
      final: true,
    });
    expect(observations).toContainEqual({
      type: 'fragment',
      fragment: expect.objectContaining({
        id: 'h1',
        text: 'uncertain',
        source: 'history',
        delivery: 'uncertain',
      }),
    });
    expect(observations).toContainEqual({
      type: 'fragment',
      fragment: expect.objectContaining({
        id: 'h2',
        text: 'hello',
        source: 'history',
        delivery: 'complete',
      }),
    });
    emitHistory([
      { id: 'h2', role: 'user', text: 'hello', delivery: 'complete' },
      {
        id: 'h3',
        role: 'assistant',
        text: 'welcome',
        delivery: 'complete',
        modality: 'speech',
      },
    ]);
    expect(
      events.filter(
        (event) => (event as { type?: string }).type === 'transcript',
      ),
    ).toEqual([
      { type: 'transcript', role: 'assistant', text: 'welcome', final: true },
    ]);
    expect(observations).toContainEqual({
      type: 'fragment',
      fragment: expect.objectContaining({
        id: 'h3',
        text: 'welcome',
        final: true,
      }),
    });
    expect(diagnostics).toContainEqual(
      expect.objectContaining({
        kind: 'activation_to_ready',
        metadata: expect.objectContaining({
          measurement: 'browser_observed_ready',
        }),
      }),
    );
    await adapter.disconnect();
    expect(getPeer().closed).toBe(true);
  });

  it('keeps post-hydration uncertain and typed history out of live captions while revising canonical items', async () => {
    const { adapter, emitHistory } = setup();
    const events: unknown[] = [];
    const observations: unknown[] = [];
    adapter.on((event) => events.push(event));
    adapter.observations.subscribe((event) => observations.push(event));
    await adapter.connect({ tools: [], instructions: '' });
    emitHistory([
      {
        id: 'later',
        role: 'assistant',
        text: 'partial',
        delivery: 'uncertain',
        modality: 'speech',
        revision: 1,
      },
      {
        id: 'typed',
        role: 'user',
        text: 'typed words',
        delivery: 'complete',
        modality: 'text',
        revision: 1,
      },
    ]);
    expect(
      events.filter(
        (event) => (event as { type?: string }).type === 'transcript',
      ),
    ).toEqual([]);
    expect(observations).toContainEqual({
      type: 'fragment',
      fragment: expect.objectContaining({
        id: 'later',
        text: 'partial',
        source: 'history',
        delivery: 'uncertain',
      }),
    });
    emitHistory([
      {
        id: 'later',
        role: 'assistant',
        text: 'revised',
        delivery: 'complete',
        modality: 'speech',
        revision: 2,
      },
      {
        id: 'typed',
        role: 'user',
        text: 'typed words',
        delivery: 'complete',
        modality: 'text',
        revision: 1,
      },
    ]);
    expect(
      events.filter(
        (event) => (event as { type?: string }).type === 'transcript',
      ),
    ).toEqual([]);
    expect(observations).toContainEqual({
      type: 'fragment',
      fragment: expect.objectContaining({
        id: 'later',
        text: 'revised',
        source: 'history',
        delivery: 'complete',
      }),
    });
    await adapter.disconnect();
  });

  it('revises live speech to history-only when an authoritative item becomes uncertain', async () => {
    const { adapter, emitHistory } = setup();
    const events: unknown[] = [];
    const observations: unknown[] = [];
    adapter.on((event) => events.push(event));
    adapter.observations.subscribe((event) => observations.push(event));
    await adapter.connect({ tools: [], instructions: '' });
    emitHistory([
      {
        id: 'speech-turn',
        role: 'assistant',
        text: 'possibly heard',
        delivery: 'complete',
        modality: 'speech',
        revision: 1,
      },
    ]);
    expect(events).toContainEqual({
      type: 'transcript',
      role: 'assistant',
      text: 'possibly heard',
      final: true,
    });
    emitHistory([
      {
        id: 'speech-turn',
        role: 'assistant',
        text: 'possibly heard',
        delivery: 'uncertain',
        modality: 'speech',
        revision: 2,
      },
    ]);
    expect(
      events.filter(
        (event) => (event as { type?: string }).type === 'transcript',
      ),
    ).toEqual([
      {
        type: 'transcript',
        role: 'assistant',
        text: 'possibly heard',
        final: true,
      },
    ]);
    expect(observations).toContainEqual({
      type: 'fragment',
      fragment: expect.objectContaining({
        id: 'speech-turn',
        source: 'history',
        delivery: 'uncertain',
      }),
    });
    await adapter.disconnect();
  });

  it('does not reclassify an evicted hydrated speech id as a new live caption', async () => {
    const entries: CloudVoiceHistoryEntry[] = Array.from(
      { length: 200 },
      (_, index) => ({
        id: `hydrated-${index}`,
        role: 'user',
        text: `spoken ${index}`,
        delivery: 'complete',
        modality: 'speech',
      }),
    );
    const { adapter, emitHistory } = setup(
      async () => new FakeStream(),
      false,
      { vad: false },
      true,
      false,
      entries,
    );
    const events: unknown[] = [];
    adapter.on((event) => events.push(event));
    await adapter.connect({ tools: [], instructions: '' });
    emitHistory([
      {
        id: 'later-new-item',
        role: 'user',
        text: 'new speech',
        delivery: 'complete',
        modality: 'speech',
        revision: 1,
      },
    ]);
    emitHistory([
      {
        id: 'hydrated-0',
        role: 'user',
        text: 'revised spoken text',
        delivery: 'complete',
        modality: 'speech',
        revision: 2,
      },
    ]);
    expect(
      events.filter(
        (event) =>
          (event as { type?: string }).type === 'transcript' &&
          (event as { text?: string }).text === 'revised spoken text',
      ),
    ).toEqual([]);
    await adapter.disconnect();
  });

  it('tracks the newest accepted revision after attempt history saturates', async () => {
    const initial: CloudVoiceHistoryEntry[] = [
      {
        id: 'revision-target',
        role: 'user',
        text: 'one',
        delivery: 'complete',
        modality: 'speech',
        revision: 1,
      },
      ...Array.from({ length: 199 }, (_, index) => ({
        id: `initial-${index}`,
        role: 'user' as const,
        text: 'old',
        delivery: 'complete' as const,
        modality: 'text' as const,
        revision: 1,
      })),
    ];
    const { adapter, emitHistory } = setup(
      async () => new FakeStream(),
      false,
      { vad: false },
      true,
      false,
      initial,
    );
    const revisions: string[] = [];
    adapter.observations.subscribe((event) => {
      if (event.type === 'fragment' && event.fragment.id === 'revision-target')
        revisions.push(event.fragment.text);
    });
    await adapter.connect({ tools: [], instructions: '' });
    for (let batch = 0; batch < 21; batch++)
      emitHistory(
        Array.from({ length: 200 }, (_, index) => ({
          id: `fill-${batch * 200 + index}`,
          role: 'user',
          text: 'fill',
          delivery: 'complete',
          modality: 'text',
          revision: 1,
        })),
      );
    emitHistory([
      {
        id: 'revision-target',
        role: 'user',
        text: 'three',
        delivery: 'complete',
        modality: 'speech',
        revision: 3,
      },
    ]);
    emitHistory([
      {
        id: 'revision-target',
        role: 'user',
        text: 'two',
        delivery: 'complete',
        modality: 'speech',
        revision: 2,
      },
    ]);
    emitHistory([
      {
        id: 'revision-target',
        role: 'user',
        text: 'three',
        delivery: 'complete',
        modality: 'speech',
        revision: 3,
      },
    ]);
    expect(revisions).toEqual(['one', 'three']);
    await adapter.disconnect();
  });

  it('retires synchronously when a connecting observer disconnects reentrantly', async () => {
    const { adapter, wireOrder, getPeer } = setup();
    adapter.on((event) => {
      if (event.type === 'state' && event.state === 'connecting')
        void adapter.disconnect();
    });
    await expect(
      adapter.connect({ tools: [], instructions: '' }),
    ).rejects.toMatchObject({
      code: 'CONNECT_SUPERSEDED',
    });
    expect(wireOrder).toEqual([]);
    expect(getPeer()).toBeUndefined();
  });

  it('correlates per-turn timing only from live semantic speech and output boundaries', async () => {
    const { adapter, emitSpeechEnded, emitOutput } = setup();
    const diagnostics: unknown[] = [];
    adapter.diagnostics?.subscribe((event) => diagnostics.push(event));
    await adapter.connect({ tools: [], instructions: '' });
    expect(diagnostics).not.toContainEqual(
      expect.objectContaining({ kind: 'speech_end_to_output_boundary' }),
    );
    emitSpeechEnded('speech-live');
    emitOutput('output-live', undefined, 'speech-live');
    expect(diagnostics).toContainEqual(
      expect.objectContaining({
        kind: 'speech_end_to_output_boundary',
        metadata: expect.objectContaining({
          measurement: 'correlated_server_output_boundary_proxy',
        }),
      }),
    );
    await adapter.disconnect();
  });

  it('stops a microphone acquired after cancellation without publishing it', async () => {
    let resolveStream!: (stream: FakeStream) => void;
    const pending = new Promise<FakeStream>((resolve) => {
      resolveStream = resolve;
    });
    const { adapter, getPeer } = setup(() => pending);
    const connecting = adapter.connect({ tools: [], instructions: '' });
    const outcome = connecting.then(
      () => undefined,
      (error: unknown) => error,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    await adapter.disconnect();
    const stream = new FakeStream();
    resolveStream(stream);
    expect(await outcome).toBeInstanceOf(Error);
    expect(await outcome).toMatchObject({ code: 'CONNECT_SUPERSEDED' });
    expect(stream.track.stopped).toBe(true);
    expect(getPeer().tracks).toHaveLength(0);
  });

  it('disposes microphone capture that resolves after the deadline before the timer callback runs', async () => {
    let resolveStream!: (stream: FakeStream) => void;
    const pending = new Promise<FakeStream>((resolve) => {
      resolveStream = resolve;
    });
    const { adapter, getPeer } = setup(() => pending);
    const startedAt = performance.now();
    const connecting = adapter.connect({ tools: [], instructions: '' });
    const outcome = connecting.then(
      () => undefined,
      (error: unknown) => error,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    const now = spyOn(performance, 'now').mockReturnValue(
      startedAt + 2 * 15_000,
    );
    try {
      const stream = new FakeStream();
      resolveStream(stream);
      expect(await outcome).toMatchObject({ code: 'CONNECTION_FAILED' });
      expect(stream.track.stopped).toBe(true);
      expect(getPeer().tracks).toHaveLength(0);
      expect(getPeer().closed).toBe(true);
    } finally {
      now.mockRestore();
    }
  });

  it('disposes VAD startup that resolves after the deadline before the timer callback runs', async () => {
    let resolveVad!: (value: { destroy: () => Promise<void> }) => void;
    let destroyed = false;
    const { adapter, getLastStream } = setup(
      async () => new FakeStream(),
      false,
      {},
    );
    vadStartup = new Promise((resolve) => {
      resolveVad = resolve;
    });
    const startedAt = performance.now();
    const connecting = adapter.connect({ tools: [], instructions: '' });
    const outcome = connecting.then(
      () => undefined,
      (error: unknown) => error,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(vadOptions).toBeDefined();
    const now = spyOn(performance, 'now').mockReturnValue(
      startedAt + 2 * 15_000,
    );
    try {
      resolveVad({
        destroy: async () => {
          destroyed = true;
        },
      });
      expect(await outcome).toMatchObject({ code: 'CONNECTION_FAILED' });
      await Promise.resolve();
      expect(destroyed).toBe(true);
      expect(getLastStream()?.track.stopped).toBe(true);
    } finally {
      now.mockRestore();
    }
  });

  it('does not enable the microphone before local RTC connection readiness', async () => {
    const { adapter, getPeer, offerSent, connectRtc } = setup(
      async () => new FakeStream(),
      false,
      { vad: false },
      false,
    );
    const connecting = adapter.connect({ tools: [], instructions: '' });
    await offerSent;
    await new Promise((resolve) => setTimeout(resolve, 0));
    adapter.inputControl?.setInputEnabled(false);
    expect(getPeer().tracks[0]?.enabled).toBe(false);
    adapter.inputControl?.setInputEnabled(true);
    connectRtc();
    await connecting;
    expect(getPeer().tracks[0]?.enabled).toBe(true);
    await adapter.disconnect();
  });

  it('preserves a synchronous connecting mute through every readiness transition', async () => {
    const { adapter, getLastStream } = setup();
    adapter.on((event) => {
      if (event.type === 'state' && event.state === 'connecting')
        adapter.inputControl?.setInputEnabled(false);
    });
    await adapter.connect({ tools: [], instructions: '' });
    expect(getLastStream()?.track.enabled).toBe(false);
    adapter.inputControl?.setInputEnabled(true);
    expect(getLastStream()?.track.enabled).toBe(true);
    await adapter.disconnect();
  });

  it('enforces the activation deadline during a stalled VAD startup and destroys its late result', async () => {
    const clock = FakeTimers.install({
      toFake: ['setTimeout', 'clearTimeout'],
    });
    let resolveVad!: (value: { destroy: () => Promise<void> }) => void;
    let destroyed = false;
    const { adapter, getLastStream } = setup(
      async () => new FakeStream(),
      false,
      {},
    );
    vadStartup = new Promise((resolve) => {
      resolveVad = resolve;
    });
    try {
      const connecting = adapter.connect({ tools: [], instructions: '' });
      const outcome = connecting.then(
        () => undefined,
        (error: unknown) => error,
      );
      await Promise.resolve();
      await Promise.resolve();
      await clock.tickAsync(15_000);
      expect(await outcome).toMatchObject({ code: 'CONNECTION_FAILED' });
      resolveVad({
        destroy: async () => {
          destroyed = true;
        },
      });
      await Promise.resolve();
      await Promise.resolve();
      expect(destroyed).toBe(true);
      expect(getLastStream()?.track.stopped).toBe(true);
    } finally {
      clock.uninstall();
    }
  });

  it('times out a pending microphone permission request and stops a late stream', async () => {
    const clock = FakeTimers.install({
      toFake: ['setTimeout', 'clearTimeout'],
    });
    let resolveStream!: (stream: FakeStream) => void;
    const pending = new Promise<FakeStream>((resolve) => {
      resolveStream = resolve;
    });
    const { adapter, getPeer } = setup(() => pending);
    try {
      const connecting = adapter.connect({ tools: [], instructions: '' });
      const outcome = connecting.then(
        () => undefined,
        (error: unknown) => error,
      );
      await clock.tickAsync(15_000);
      expect(await outcome).toMatchObject({ code: 'CONNECTION_FAILED' });
      const stream = new FakeStream();
      resolveStream(stream);
      await Promise.resolve();
      await Promise.resolve();
      expect(stream.track.stopped).toBe(true);
      expect(getPeer().tracks).toHaveLength(0);
    } finally {
      clock.uninstall();
    }
  });

  it('keeps input closed during deferred VAD initialization and retires a late VAD', async () => {
    let resolveVad!: (value: { destroy: () => Promise<void> }) => void;
    let destroyed = false;
    const { adapter, getLastStream } = setup(
      async () => new FakeStream(),
      false,
      {},
    );
    vadStartup = new Promise((resolve) => {
      resolveVad = resolve;
    });
    const connecting = adapter.connect({ tools: [], instructions: '' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(getLastStream()?.track.enabled).toBe(false);
    adapter.inputControl?.setInputEnabled(false);
    adapter.inputControl?.setInputEnabled(true);
    expect(getLastStream()?.track.enabled).toBe(false);
    await adapter.disconnect();
    resolveVad({
      destroy: async () => {
        destroyed = true;
      },
    });
    await expect(connecting).rejects.toMatchObject({
      code: 'CONNECT_SUPERSEDED',
    });
    await Promise.resolve();
    expect(destroyed).toBe(true);
    expect(getLastStream()?.track.stopped).toBe(true);
  });

  it('does not publish an old peer measurement after reconnect during an RTC stats read', async () => {
    const { adapter, getPeer, emitSpeechEnded, emitOutput } = setup();
    const diagnostics: unknown[] = [];
    adapter.diagnostics?.subscribe((event) => diagnostics.push(event));
    await adapter.connect({ tools: [], instructions: '' });
    const peer = getPeer();
    let sample = 0;
    let resolveStats!: (value: RTCStatsReport) => void;
    peer.getStats = async () => {
      sample++;
      if (sample === 1)
        return new Map([
          ['audio', { type: 'inbound-rtp', kind: 'audio', bytesReceived: 10 }],
        ]) as unknown as RTCStatsReport;
      return new Promise((resolve) => {
        resolveStats = resolve;
      });
    };
    emitSpeechEnded('old-speech');
    emitOutput('old-output', undefined, 'old-speech');
    await new Promise((resolve) => setTimeout(resolve, 120));
    await adapter.disconnect();
    await adapter.connect({ tools: [], instructions: '' });
    resolveStats(
      new Map([
        ['audio', { type: 'inbound-rtp', kind: 'audio', bytesReceived: 20 }],
      ]) as unknown as RTCStatsReport,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(diagnostics).not.toContainEqual(
      expect.objectContaining({
        kind: 'speech_end_to_first_inbound_audio_bytes',
      }),
    );
    await adapter.disconnect();
  });

  it('preserves settled outcomes and clips summaries at the UTF-8 byte limit', async () => {
    const { adapter, sent, emit } = setup();
    const calls: string[] = [];
    adapter.on((event) => {
      if (event.type === 'tool_call') calls.push(event.callId);
    });
    await adapter.connect({ tools: [], instructions: '' });
    emit({
      invocationId: 'inv-1',
      callId: 'provider-1',
      name: 'submit_intent',
      argumentsJson: '{"intent":"open"}',
    });
    const callId = calls[0];
    const raw = sent.at(-1);
    if (!callId || raw === undefined)
      throw new Error('Tool call was not emitted');
    await adapter.sendToolResult(
      callId,
      { ok: false, summary: '🙂'.repeat(1_000) },
      'not_submitted',
    );
    const result = JSON.parse(sent.at(-1) ?? '') as {
      readonly 2: { readonly status: string; readonly summary: string };
    };
    expect(result[2].status).toBe('not_submitted');
    expect(new TextEncoder().encode(result[2].summary)).toHaveLength(2_048);
    await adapter.disconnect();
  });

  it('cleans up local media when the server rejects the SDP exchange', async () => {
    const { adapter, getPeer } = setup(async () => new FakeStream(), true);
    const connecting = adapter.connect({ tools: [], instructions: '' });
    await expect(connecting).rejects.toThrow('SDP rejected');
    expect(getPeer().closed).toBe(true);
    expect(adapter.getAudioStreams()).toEqual({});
  });

  it('keeps interrupted audio muted until the matching fresh output boundary', async () => {
    const { adapter, getPeer, audios, interruptions, emitOutput } = setup(
      async () => new FakeStream(),
      false,
      {},
    );
    await adapter.connect({ tools: [], instructions: '' });
    getPeer().ontrack?.({ streams: [new FakeStream()] });
    await vadOptions?.startTurn();
    const interruptionId = interruptions[0];
    expect(interruptionId).toBeDefined();
    expect(audios[0]?.muted).toBe(true);
    await vadOptions?.endTurn();
    await vadOptions?.cancelTurn();
    expect(audios[0]?.muted).toBe(true);
    emitOutput('output-old', 'another-interruption');
    expect(audios[0]?.muted).toBe(true);
    emitOutput('output-fresh', interruptionId!);
    expect(audios[0]?.muted).toBe(false);
    await adapter.disconnect();
  });

  it('fails activation closed when default VAD startup fails', async () => {
    const { adapter, getPeer, getLastStream } = setup(
      async () => new FakeStream(),
      false,
      {},
    );
    vadStartupError = new Error('VAD boot failed');
    await expect(
      adapter.connect({ tools: [], instructions: '' }),
    ).rejects.toThrow('VAD boot failed');
    expect(vadMicEnabledOnStart).toBe(false);
    expect(getPeer().closed).toBe(true);
    expect(getLastStream()?.track.stopped).toBe(true);
  });

  it('terminates voice on default VAD runtime failure', async () => {
    const { adapter, getLastStream } = setup(
      async () => new FakeStream(),
      false,
      {},
    );
    const events: string[] = [];
    adapter.on((event) => {
      if (event.type === 'state') events.push(event.state);
    });
    await adapter.connect({ tools: [], instructions: '' });
    expect(vadMicEnabledOnStart).toBe(false);
    await vadOptions?.onFailure(new Error('detector failure'), {
      turnActive: false,
      retire: async () => {},
    });
    expect(events.at(-1)).toBe('idle');
    expect(getLastStream()?.track.stopped).toBe(true);
  });

  it('does not leave readiness rejections unhandled when activation throws synchronously', async () => {
    const { adapter } = setup(
      async () => new FakeStream(),
      false,
      { vad: false },
      true,
      true,
    );
    await expect(
      adapter.connect({ tools: [], instructions: '' }),
    ).rejects.toThrow('Activation rejected synchronously');
  });

  it('resets input mute when reconnecting the same adapter', async () => {
    const { adapter, getLastStream } = setup();
    await adapter.connect({ tools: [], instructions: '' });
    adapter.inputControl?.setInputEnabled(false);
    await adapter.disconnect();
    await adapter.connect({ tools: [], instructions: '' });
    expect(getLastStream()?.track.enabled).toBe(true);
    await adapter.disconnect();
  });

  it('ignores a stale playback promise after reconnect', async () => {
    const { adapter, getPeer, setNextAudioPlay } = setup();
    let rejectOldPlayback!: (error: Error) => void;
    await adapter.connect({ tools: [], instructions: '' });
    setNextAudioPlay(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectOldPlayback = reject;
        }),
    );
    getPeer().ontrack?.({ streams: [new FakeStream()] });
    await adapter.disconnect();
    await adapter.connect({ tools: [], instructions: '' });
    getPeer().ontrack?.({ streams: [new FakeStream()] });
    await Promise.resolve();
    rejectOldPlayback(new Error('old playback failed'));
    await Promise.resolve();
    expect(adapter.playbackControl?.isBlocked()).toBe(false);
    await adapter.disconnect();
  });

  it('routes sideband tool calls once and returns only the settled summary', async () => {
    const { adapter, sent, emit } = setup();
    const events: Array<{ type: string; callId?: string }> = [];
    adapter.on((event) => events.push(event));
    await adapter.connect({ tools: [], instructions: '' });
    emit({
      invocationId: 'inv',
      callId: 'provider-call',
      name: 'submit_intent',
      argumentsJson: '{"intent":"open"}',
    });
    const call = events.find((event) => event.type === 'tool_call');
    expect(call?.callId).toBeDefined();
    emit({
      invocationId: 'inv',
      callId: 'provider-call',
      name: 'submit_intent',
      argumentsJson: '{"intent":"open"}',
    });
    expect(events.filter((event) => event.type === 'tool_call')).toHaveLength(
      1,
    );
    await adapter.sendToolResult(call!.callId!, {
      ok: true,
      summary: 'ready',
      userMessage: 'Done',
    });
    expect(JSON.parse(sent[1]!)).toEqual(
      expect.arrayContaining(['inv', { status: 'applied', summary: 'Done' }]),
    );
    await adapter.disconnect();
  });
});
