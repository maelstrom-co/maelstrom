import {
  synthesizeSpeech,
  type SpeechFrame,
} from '@maelstrom-co/speech-elevenlabs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createElevenLabsTTDTransport,
  TTD_ENDPOINT,
} from './elevenlabs-ttd-transport';

class FakeSocket {
  static instances: FakeSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.instances.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  message(data: unknown) {
    this.onmessage?.({ data: JSON.stringify(data) });
  }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

const completeSetup = () => ({
  apiKey: 'visitor-secret',
  voiceId: 'v',
});

beforeEach(() => {
  vi.stubEnv('VITE_HOSTED', '0');
  vi.stubEnv('DEV', true);
  vi.stubGlobal('window', {
    location: { hostname: 'localhost', protocol: 'http:' },
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  FakeSocket.instances = [];
});

describe('ElevenLabs TTD transport', () => {
  it('fails closed without complete setup and creates no socket', async () => {
    const transport = createElevenLabsTTDTransport({
      getSetup: () => ({ ...completeSetup(), apiKey: null }),
      socketFactory: (url) => new FakeSocket(url) as unknown as WebSocket,
    });
    await expect(
      transport(
        {
          text: 'hello',
          model: 'eleven_v4',
          voiceId: 'v',
          signal: new AbortController().signal,
        },
        () => {},
      ),
    ).rejects.toMatchObject({ category: 'setup' });
    expect(FakeSocket.instances).toHaveLength(0);
  });

  it('rejects an already-aborted request before creating a socket', async () => {
    const controller = new AbortController();
    controller.abort();
    const transport = createElevenLabsTTDTransport({
      getSetup: completeSetup,
      socketFactory: (url) => new FakeSocket(url) as unknown as WebSocket,
    });

    await expect(
      transport(
        {
          text: 'hello',
          model: 'eleven_v4',
          voiceId: 'v',
          signal: controller.signal,
        },
        () => {},
      ),
    ).rejects.toMatchObject({ category: 'setup' });
    expect(FakeSocket.instances).toHaveLength(0);
  });

  it.each([
    ['insecure non-loopback origin', '0', 'demo.example.com', 'http:'],
    ['insecure loopback production build', '0', 'localhost', 'http:'],
  ])(
    'does not open a TTD socket for %s',
    async (_reason, hosted, hostname, protocol) => {
      vi.stubEnv('VITE_HOSTED', hosted);
      vi.stubEnv('DEV', false);
      vi.stubGlobal('window', { location: { hostname, protocol } });
      const transport = createElevenLabsTTDTransport({
        getSetup: completeSetup,
        socketFactory: (url) => new FakeSocket(url) as unknown as WebSocket,
      });
      await expect(
        transport(
          { text: 'hello', model: 'eleven_v4', voiceId: 'v' },
          () => {},
        ),
      ).rejects.toMatchObject({ category: 'setup' });
      expect(FakeSocket.instances).toHaveLength(0);
    },
  );

  it('allows direct speech on an HTTPS hosted preview with only the key and voice ID', async () => {
    vi.stubEnv('VITE_HOSTED', '1');
    vi.stubGlobal('window', {
      location: { hostname: 'preview.example.test', protocol: 'https:' },
    });
    const transport = createElevenLabsTTDTransport({
      getSetup: completeSetup,
      socketFactory: (url) => new FakeSocket(url) as unknown as WebSocket,
    });
    const request = transport(
      { text: 'preview speech', model: 'eleven_v4', voiceId: 'v' },
      () => {},
    );
    expect(FakeSocket.instances).toHaveLength(1);
    FakeSocket.instances[0]!.close();
    await expect(request).rejects.toMatchObject({ category: 'transport' });
  });

  it('uses the exact selected model, authenticates first, then sends complete input and close before completion', async () => {
    FakeSocket.instances = [];
    const frames: SpeechFrame[] = [];
    const transport = createElevenLabsTTDTransport({
      getSetup: completeSetup,
      socketFactory: (url) => new FakeSocket(url) as unknown as WebSocket,
    });
    const run = transport(
      {
        text: 'complete text',
        model: 'eleven_v4_turbo',
        voiceId: 'v',
      },
      (frame) => frames.push(frame),
    );
    const socket = FakeSocket.instances[0]!;
    expect(socket.url).toBe(TTD_ENDPOINT('eleven_v4_turbo'));
    socket.open();
    expect(socket.sent.map((frame) => JSON.parse(frame))).toEqual([
      { voices: ['v'], xi_api_key: 'visitor-secret' },
      { inputs: [{ text: 'complete text', voice_id: 'v' }] },
      { close_socket: true },
    ]);
    expect(socket.readyState).toBe(1);
    socket.message({ audio: 'AQI=' });
    socket.message({ is_final_audio_for_turn: true });
    expect(frames).toHaveLength(1);
    socket.message({ is_final: true });
    await run;
    expect(frames.map((frame) => frame.type)).toEqual(['audio', 'completed']);
    expect(socket.readyState).toBe(3);
  });

  it('accepts null alignment metadata while rejecting malformed values', async () => {
    const transport = createElevenLabsTTDTransport({
      getSetup: completeSetup,
      socketFactory: (url) => new FakeSocket(url) as unknown as WebSocket,
    });
    const run = transport(
      { text: 'text', model: 'eleven_v4', voiceId: 'v' },
      () => {},
    );
    const socket = FakeSocket.instances[0]!;
    socket.open();
    socket.message({
      audio: 'AQI=',
      alignment: null,
      normalized_alignment: null,
    });
    socket.message({ is_final: true });
    await expect(run).resolves.toBeUndefined();

    const invalid = transport(
      { text: 'text', model: 'eleven_v4', voiceId: 'v' },
      () => {},
    );
    const nextSocket = FakeSocket.instances[1]!;
    nextSocket.open();
    nextSocket.message({ audio: 'AQI=', alignment: 'invalid' });
    await expect(invalid).rejects.toMatchObject({ category: 'stream' });
  });

  it('times out a silent socket and resets inactivity when audio arrives', async () => {
    vi.useFakeTimers();
    const transport = createElevenLabsTTDTransport({
      getSetup: completeSetup,
      socketFactory: (url) => new FakeSocket(url) as unknown as WebSocket,
    });
    const silent = transport(
      { text: 'text', model: 'eleven_v4', voiceId: 'v' },
      () => {},
    );
    const silentFailure = expect(silent).rejects.toMatchObject({
      category: 'transport',
    });
    await vi.advanceTimersByTimeAsync(15_000);
    await silentFailure;
    expect(FakeSocket.instances[0]?.readyState).toBe(3);

    const healthy = transport(
      { text: 'text', model: 'eleven_v4', voiceId: 'v' },
      () => {},
    );
    const socket = FakeSocket.instances[1]!;
    socket.open();
    await vi.advanceTimersByTimeAsync(25_000);
    socket.message({ audio: 'AQI=' });
    await vi.advanceTimersByTimeAsync(25_000);
    socket.message({ is_final: true });
    await expect(healthy).resolves.toBeUndefined();
  });

  it('maps the other explicit model to its own fixed endpoint', async () => {
    FakeSocket.instances = [];
    const transport = createElevenLabsTTDTransport({
      getSetup: completeSetup,
      socketFactory: (url) => new FakeSocket(url) as unknown as WebSocket,
    });
    const controller = new AbortController();
    const run = transport(
      {
        text: 'complete',
        model: 'eleven_v4',
        voiceId: 'v',
        signal: controller.signal,
      },
      () => {},
    );
    expect(FakeSocket.instances[0]?.url).toBe(TTD_ENDPOINT('eleven_v4'));
    controller.abort();
    await expect(run).rejects.toMatchObject({ category: 'setup' });
  });

  it('rejects malformed, scalar, array, null and unsupported frames before a later final marker', async () => {
    const malformed: unknown[] = [
      null,
      42,
      'frame',
      [],
      {},
      { unsupported: true },
      { is_final: 'true' },
    ];
    const transport = createElevenLabsTTDTransport({
      getSetup: completeSetup,
      socketFactory: (url) => new FakeSocket(url) as unknown as WebSocket,
    });
    for (const value of malformed) {
      FakeSocket.instances = [];
      const frames: SpeechFrame[] = [];
      const run = transport(
        { text: 'text', model: 'eleven_v4', voiceId: 'v' },
        (frame) => frames.push(frame),
      );
      const socket = FakeSocket.instances[0]!;
      socket.open();
      socket.message(value);
      socket.message({ is_final: true });
      await expect(run).rejects.toMatchObject({ category: 'stream' });
      expect(frames.map((frame) => frame.type)).not.toContain('completed');
    }
  });

  it('errors the SDK stream when a protocol error follows partial audio', async () => {
    FakeSocket.instances = [];
    const transport = createElevenLabsTTDTransport({
      getSetup: completeSetup,
      socketFactory: (url) => new FakeSocket(url) as unknown as WebSocket,
    });
    const streamRequest = synthesizeSpeech({
      text: 'text',
      model: 'eleven_v4',
      voiceId: 'v',
      transport,
    });
    const socket = FakeSocket.instances[0]!;
    socket.open();
    socket.message({ audio: 'AQI=' });
    const stream = await streamRequest;
    const reader = stream.getReader();
    expect((await reader.read()).value).toEqual(new Uint8Array([1, 2]));
    socket.message({
      error: 'raw vendor error',
      message: 'raw vendor error',
      code: 'invalid',
    });
    await expect(reader.read()).rejects.toThrow(/generation failed/i);
  });

  it('does not emit success after invalid audio in a frame that also marks final', async () => {
    FakeSocket.instances = [];
    const frames: SpeechFrame[] = [];
    const transport = createElevenLabsTTDTransport({
      getSetup: completeSetup,
      socketFactory: (url) => new FakeSocket(url) as unknown as WebSocket,
    });
    const run = transport(
      { text: 'text', model: 'eleven_v4', voiceId: 'v' },
      (frame) => frames.push(frame),
    );
    const socket = FakeSocket.instances[0]!;
    socket.open();
    socket.message({ audio: '!', is_final: true });

    await expect(run).rejects.toMatchObject({ category: 'stream' });
    expect(frames.map((frame) => frame.type)).not.toContain('completed');
  });

  it('classifies vendor errors generically and records whether audio bytes arrived without exposing vendor payload', async () => {
    const runFailure = async (withAudio: boolean) => {
      FakeSocket.instances = [];
      const transport = createElevenLabsTTDTransport({
        getSetup: completeSetup,
        socketFactory: (url) => new FakeSocket(url) as unknown as WebSocket,
      });
      const run = transport(
        { text: 'text', model: 'eleven_v4', voiceId: 'v' },
        () => {},
      );
      const socket = FakeSocket.instances[0]!;
      socket.open();
      if (withAudio) socket.message({ audio: 'AQI=' });
      socket.message({
        error: 'private vendor detail',
        message: 'private vendor detail',
        code: 'undocumented-code',
      });
      await expect(run).rejects.toMatchObject({
        category: 'unknown',
        audioReceived: withAudio,
      });
      await expect(run).rejects.not.toThrow('private vendor detail');
    };
    await runFailure(false);
    await runFailure(true);
  });

  it('rejects close or turn-final without is_final and reports vendor errors without raw payload', async () => {
    FakeSocket.instances = [];
    const transport = createElevenLabsTTDTransport({
      getSetup: completeSetup,
      socketFactory: (url) => new FakeSocket(url) as unknown as WebSocket,
    });
    const run = transport(
      { text: 'hi', model: 'eleven_v4', voiceId: 'v' },
      () => {},
    );
    const socket = FakeSocket.instances[0]!;
    socket.open();
    socket.message({ is_final_audio_for_turn: true });
    socket.close();
    await expect(run).rejects.toMatchObject({ category: 'transport' });

    FakeSocket.instances = [];
    const failed = transport(
      { text: 'hi', model: 'eleven_v4', voiceId: 'v' },
      () => {},
    );
    const failedSocket = FakeSocket.instances[0]!;
    failedSocket.open();
    failedSocket.message({
      error: 'secret detail',
      message: 'secret detail',
      code: 'invalid',
    });
    await expect(failed).rejects.toThrow(/generation failed/i);
    await tick();
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it('aborts by closing the owned socket and rejects late frames', async () => {
    FakeSocket.instances = [];
    const controller = new AbortController();
    const transport = createElevenLabsTTDTransport({
      getSetup: completeSetup,
      socketFactory: (url) => new FakeSocket(url) as unknown as WebSocket,
    });
    const run = transport(
      {
        text: 'hi',
        model: 'eleven_v4',
        voiceId: 'v',
        signal: controller.signal,
      },
      () => {},
    );
    const socket = FakeSocket.instances[0]!;
    socket.open();
    controller.abort();
    await expect(run).rejects.toMatchObject({ category: 'setup' });
    socket.message({ audio: 'AQI=' });
  });
});
