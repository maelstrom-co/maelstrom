import { SessionId } from '@maelstrom-co/protocol';
import { RealtimeSession } from '@maelstrom-co/realtime';
import type { RealtimeInstance } from '@maelstrom-co/realtime';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEMO_GREETING } from './demo-greeting-tts';
import { demoVoiceOpening } from './demo-voice';
import {
  clearElevenLabsApiKey,
  playgroundKeyStore,
  setElevenLabsApiKey,
  setElevenLabsConversationSetup,
  setSpeechElevenLabsSetup,
} from './playground-key-store';
import { selectVoiceProvider, voiceProviderStore } from './voice-provider';

interface ConstructedOpenAIAdapter {
  activateAudioCalls: number;
  options: { mintToken: () => Promise<unknown> };
}

const constructed = vi.hoisted(() => ({
  liveKit: [] as Array<Record<string, unknown>>,
  openAI: [] as ConstructedOpenAIAdapter[],
  live: [] as unknown[],
  activateAudioError: undefined as Error | undefined,
}));

const mint = vi.hoisted(() => ({
  server: vi.fn(() => Promise.resolve({})),
  browser: vi.fn(() => Promise.resolve({})),
}));

vi.mock('@maelstrom-co/realtime-livekit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@maelstrom-co/realtime-livekit')>()),
  LiveKitAdapter: class {
    constructor(options: Record<string, unknown>) {
      constructed.liveKit.push(options);
    }
  },
}));
vi.mock('@maelstrom-co/realtime-openai', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@maelstrom-co/realtime-openai')>()),
  OpenAIAdapter: class {
    activateAudioCalls = 0;
    options: ConstructedOpenAIAdapter['options'];
    constructor(options: ConstructedOpenAIAdapter['options']) {
      this.options = options;
      constructed.openAI.push(this);
    }
    activateAudio() {
      this.activateAudioCalls += 1;
      return constructed.activateAudioError
        ? Promise.reject(constructed.activateAudioError)
        : Promise.resolve();
    }
  },
}));
vi.mock('@maelstrom-co/realtime-openai-live', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@maelstrom-co/realtime-openai-live')
  >()),
  OpenAILiveAdapter: class {
    constructor(options: unknown) {
      constructed.live.push(options);
    }
  },
}));
vi.mock('./mint-token', () => ({
  mintOpenAIToken: mint.server,
  createBrowserMintToken: () => mint.browser,
}));
vi.mock('./voice/get-livekit-token', () => ({
  getLivekitToken: () => Promise.resolve(),
}));

const { createAdapter, prepareBrowserOpenAIVoice } =
  await import('./voice-adapter');

const sessionId = SessionId('session-1');

class OfflineConversationSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  readyState = OfflineConversationSocket.CONNECTING;
  bufferedAmount = 0;
  sent: Array<Record<string, unknown>> = [];
  #listeners = new Map<string, Set<(event: MessageEvent) => void>>();

  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
  ): void {
    const handlers = this.#listeners.get(type) ?? new Set();
    handlers.add((event) =>
      typeof listener === 'function'
        ? listener(event as Event)
        : listener.handleEvent(event as Event),
    );
    this.#listeners.set(type, handlers);
    if (type === 'open') queueMicrotask(() => this.open());
  }

  removeEventListener(): void {}

  send(raw: string): void {
    const message = JSON.parse(raw) as Record<string, unknown>;
    this.sent.push(message);
    if (message.type === 'conversation_initiation_client_data') {
      queueMicrotask(() =>
        this.#emit(
          'message',
          JSON.stringify({
            type: 'conversation_initiation_metadata',
            conversation_initiation_metadata_event: {
              user_input_audio_format: 'pcm_16000',
              agent_output_audio_format: 'pcm_16000',
            },
          }),
        ),
      );
    }
  }

  close(): void {
    this.readyState = 3;
  }

  private open(): void {
    this.readyState = OfflineConversationSocket.OPEN;
    this.#emit('open', '');
  }

  #emit(type: string, data: string): void {
    for (const listener of this.#listeners.get(type) ?? [])
      listener({ data } as MessageEvent);
  }
}

class OfflineAudioContext {
  currentTime = 0;
  state = 'running';
  destination = {};
  addEventListener(): void {}
  removeEventListener(): void {}
  async resume(): Promise<void> {}
  async close(): Promise<void> {
    this.state = 'closed';
  }
  createMediaStreamDestination() {
    return { stream: {}, disconnect() {} };
  }
  createMediaStreamSource() {
    return { connect() {}, disconnect() {} };
  }
  createScriptProcessor() {
    return { onaudioprocess: null, connect() {}, disconnect() {} };
  }
  createGain() {
    return { gain: { value: 1 }, connect() {}, disconnect() {} };
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  constructed.liveKit.length = 0;
  constructed.openAI.length = 0;
  constructed.live.length = 0;
  constructed.activateAudioError = undefined;
  playgroundKeyStore.setState(() => ({
    apiKey: null,
    elevenLabsApiKey: null,
    elevenLabsAgentId: null,
    elevenLabsVoiceId: null,
    elevenLabsSetupReceipt: null,
    speechElevenLabsApiKey: null,
    speechElevenLabsVoiceId: null,
  }));
  voiceProviderStore.setState(() => ({ provider: 'live' }));
});

describe('createAdapter', () => {
  it('connects the ElevenLabs factory through the provider opening policy and RealtimeSession offline', async () => {
    vi.stubEnv('VITE_HOSTED', '0');
    vi.stubEnv('VITE_BROWSER_KEY_MODE', '0');
    vi.stubEnv('DEV', true);
    vi.stubGlobal('window', {
      location: { hostname: 'localhost', protocol: 'http:' },
    });
    vi.stubGlobal('WebSocket', OfflineConversationSocket);
    playgroundKeyStore.setState(() => ({
      apiKey: 'independent-openai-planning-key',
      elevenLabsApiKey: 'visitor-elevenlabs-key',
      elevenLabsAgentId: 'private-agent',
      elevenLabsVoiceId: 'shared-voice',
      elevenLabsSetupReceipt: null,
      speechElevenLabsApiKey: null,
      speechElevenLabsVoiceId: null,
    }));
    const request = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            signed_url:
              'wss://api.elevenlabs.io/v1/convai/conversation?token=offline',
          }),
          { status: 200 },
        ),
    );
    const socket = new OfflineConversationSocket();
    const stream = {
      getTracks: () => [{ enabled: true, stop: vi.fn() }],
      getAudioTracks: () => [{ enabled: true, stop: vi.fn() }],
    } as unknown as MediaStream;
    const adapter = createAdapter('elevenlabs', sessionId, {
      request: request as typeof fetch,
      createWebSocket: () => socket as unknown as WebSocket,
      getUserMedia: async () => stream,
      createAudioContext: () =>
        new OfflineAudioContext() as unknown as AudioContext,
    });
    const opening = demoVoiceOpening(DEMO_GREETING)({
      provider: 'elevenlabs',
      sessionId,
    });
    expect(opening).toBeUndefined();
    const instance = {
      submitIntent: async () => ({}),
      waitForIdle: async () => {},
      getStructuralSnapshot: () => ({
        instances: [],
        layout: null,
        layoutMode: 'grid',
        chartDimensions: { rows: 8, columns: 12 },
      }),
      getCapabilitySnapshot: () => ({ vessels: [] }),
      onSettled: () => () => {},
      addAssistantMessageAcknowledged: async () => 'inserted',
      observeEngineConnection: (handler: (connected: boolean) => void) => {
        handler(true);
        return () => {};
      },
    } satisfies RealtimeInstance;
    const session = new RealtimeSession({
      adapter,
      instance,
      sessionId,
    });

    const connecting = session.connect();
    await connecting;

    expect(session.state).toBe('connected');
    expect(request).toHaveBeenCalledOnce();
    expect(socket.sent).toContainEqual(
      expect.objectContaining({ type: 'conversation_initiation_client_data' }),
    );
    expect(socket.sent).not.toContainEqual(
      expect.objectContaining({ type: 'user_audio_chunk' }),
    );
    await session.disconnect();
  });

  it('allows independent speech setup edits while a signed URL is being issued', async () => {
    vi.stubEnv('VITE_HOSTED', '0');
    vi.stubEnv('VITE_BROWSER_KEY_MODE', '0');
    vi.stubEnv('DEV', true);
    vi.stubGlobal('window', {
      location: { hostname: 'localhost', protocol: 'http:' },
    });
    setElevenLabsConversationSetup({
      openAIApiKey: 'planning-key',
      apiKey: 'conversation-key',
      agentId: 'conversation-agent',
      voiceId: 'conversation-voice',
      receipt: null,
    });
    let resolveRequest!: (response: Response) => void;
    const request = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveRequest = resolve;
        }),
    );
    const adapter = createAdapter('elevenlabs', sessionId, {
      request: request as typeof fetch,
      createWebSocket: () =>
        new OfflineConversationSocket() as unknown as WebSocket,
      getUserMedia: async () =>
        ({
          getTracks: () => [{ enabled: true, stop: vi.fn() }],
          getAudioTracks: () => [{ enabled: true, stop: vi.fn() }],
        }) as unknown as MediaStream,
      createAudioContext: () =>
        new OfflineAudioContext() as unknown as AudioContext,
    });

    const connecting = adapter.connect({
      tools: [],
      instructions: 'Use the UI tools.',
    });
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
    setSpeechElevenLabsSetup('speech-key', 'speech-voice');
    resolveRequest(
      new Response(
        JSON.stringify({
          signed_url:
            'wss://api.elevenlabs.io/v1/convai/conversation?token=signed',
        }),
        { status: 200 },
      ),
    );
    await expect(connecting).resolves.toBeUndefined();
    await adapter.disconnect();
  });

  it('rejects a signed URL when conversation setup is removed and replaced during issuance', async () => {
    vi.stubEnv('VITE_HOSTED', '0');
    vi.stubEnv('VITE_BROWSER_KEY_MODE', '0');
    vi.stubEnv('DEV', true);
    vi.stubGlobal('window', {
      location: { hostname: 'localhost', protocol: 'http:' },
    });
    setElevenLabsConversationSetup({
      openAIApiKey: 'planning-key',
      apiKey: 'conversation-key',
      agentId: 'conversation-agent',
      voiceId: 'conversation-voice',
      receipt: null,
    });
    let resolveRequest!: (response: Response) => void;
    const request = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveRequest = resolve;
        }),
    );
    const adapter = createAdapter('elevenlabs', sessionId, {
      request: request as typeof fetch,
      createWebSocket: () =>
        new OfflineConversationSocket() as unknown as WebSocket,
      getUserMedia: async () =>
        ({
          getTracks: () => [{ enabled: true, stop: vi.fn() }],
        }) as unknown as MediaStream,
      createAudioContext: () =>
        new OfflineAudioContext() as unknown as AudioContext,
    });

    const connecting = adapter.connect({
      tools: [],
      instructions: 'Use the UI tools.',
    });
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
    setElevenLabsApiKey('replacement-key');
    setElevenLabsConversationSetup({
      apiKey: 'conversation-key',
      agentId: 'conversation-agent',
      voiceId: 'conversation-voice',
      receipt: null,
    });
    resolveRequest(
      new Response(
        JSON.stringify({
          signed_url:
            'wss://api.elevenlabs.io/v1/convai/conversation?token=signed',
        }),
        { status: 200 },
      ),
    );
    await expect(connecting).rejects.toThrow(/elevenlabs connection failed/i);
  });

  it('builds a direct ElevenLabs adapter from the separate visitor setup', () => {
    vi.stubEnv('VITE_HOSTED', '0');
    vi.stubEnv('VITE_BROWSER_KEY_MODE', '0');
    vi.stubEnv('DEV', true);
    vi.stubGlobal('window', {
      location: { hostname: 'localhost', protocol: 'http:' },
    });
    playgroundKeyStore.setState(() => ({
      apiKey: 'openai-planning-key',
      elevenLabsApiKey: 'visitor-elevenlabs-key',
      elevenLabsAgentId: 'private-agent',
      elevenLabsVoiceId: 'shared-voice',
      elevenLabsSetupReceipt: null,
      speechElevenLabsApiKey: null,
      speechElevenLabsVoiceId: null,
    }));

    const adapter = createAdapter('elevenlabs', sessionId);
    expect(adapter.constructor.name).toBe('ElevenLabsAdapter');
    expect(constructed.openAI).toHaveLength(0);
    expect(constructed.live).toHaveLength(0);
  });

  it('reconnects a retained ElevenLabs adapter with replacement setup', async () => {
    vi.stubEnv('VITE_HOSTED', '0');
    vi.stubEnv('VITE_BROWSER_KEY_MODE', '0');
    vi.stubEnv('DEV', true);
    vi.stubGlobal('window', {
      location: { hostname: 'localhost', protocol: 'http:' },
    });
    const setup = (apiKey: string, agentId: string, voiceId: string) => ({
      apiKey: 'openai-planning-key',
      elevenLabsApiKey: apiKey,
      elevenLabsAgentId: agentId,
      elevenLabsVoiceId: voiceId,
      elevenLabsSetupReceipt: null,
      speechElevenLabsApiKey: null,
      speechElevenLabsVoiceId: null,
    });
    playgroundKeyStore.setState(() =>
      setup('old-elevenlabs-key', 'old-agent', 'old-voice'),
    );
    const request = vi.fn(
      async (input: RequestInfo | URL, _init?: RequestInit) => {
        const url = new URL(String(input));
        return new Response(
          JSON.stringify({
            signed_url: `wss://api.elevenlabs.io/v1/convai/conversation?token=${url.searchParams.get('agent_id')}`,
          }),
          { status: 200 },
        );
      },
    );
    const sockets: OfflineConversationSocket[] = [];
    const stream = {
      getTracks: () => [{ enabled: true, stop: vi.fn() }],
      getAudioTracks: () => [{ enabled: true, stop: vi.fn() }],
    } as unknown as MediaStream;
    const adapter = createAdapter('elevenlabs', sessionId, {
      request: request as typeof fetch,
      createWebSocket: () => {
        const socket = new OfflineConversationSocket();
        sockets.push(socket);
        return socket as unknown as WebSocket;
      },
      getUserMedia: async () => stream,
      createAudioContext: () =>
        new OfflineAudioContext() as unknown as AudioContext,
    });

    await adapter.connect({ tools: [], instructions: 'Use the UI tools.' });
    expect(String(request.mock.calls[0]?.[0])).toContain('agent_id=old-agent');
    expect(request.mock.calls[0]?.[1]).toMatchObject({
      headers: { 'xi-api-key': 'old-elevenlabs-key' },
    });
    expect(sockets[0]?.sent).toContainEqual(
      expect.objectContaining({
        conversation_config_override: {
          agent: { prompt: { prompt: 'Use the UI tools.' } },
          tts: { voice_id: 'old-voice' },
        },
      }),
    );
    await adapter.disconnect();

    playgroundKeyStore.setState(() =>
      setup('new-elevenlabs-key', 'new-agent', 'new-voice'),
    );
    await adapter.connect({ tools: [], instructions: 'Use the UI tools.' });

    expect(request).toHaveBeenCalledTimes(2);
    expect(String(request.mock.calls[1]?.[0])).toContain('agent_id=new-agent');
    expect(request.mock.calls[1]?.[1]).toMatchObject({
      headers: { 'xi-api-key': 'new-elevenlabs-key' },
    });
    expect(sockets[1]?.sent).toContainEqual(
      expect.objectContaining({
        conversation_config_override: {
          agent: { prompt: { prompt: 'Use the UI tools.' } },
          tts: { voice_id: 'new-voice' },
        },
      }),
    );
    await adapter.disconnect();
  });

  it('recovers after a key remount with incomplete retained ElevenLabs selection', async () => {
    vi.stubEnv('VITE_HOSTED', '0');
    vi.stubEnv('VITE_BROWSER_KEY_MODE', '1');
    vi.stubEnv('DEV', true);
    vi.stubGlobal('window', {
      location: { hostname: 'localhost', protocol: 'http:' },
    });
    playgroundKeyStore.setState(() => ({
      apiKey: 'old-openai-key',
      elevenLabsApiKey: 'old-elevenlabs-key',
      elevenLabsAgentId: 'old-agent',
      elevenLabsVoiceId: 'old-voice',
      elevenLabsSetupReceipt: null,
      speechElevenLabsApiKey: null,
      speechElevenLabsVoiceId: null,
    }));
    voiceProviderStore.setState(() => ({ provider: 'elevenlabs' }));
    clearElevenLabsApiKey();
    playgroundKeyStore.setState((state) => ({
      ...state,
      apiKey: 'replacement-openai-key',
    }));

    const request = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(
          JSON.stringify({
            signed_url:
              'wss://api.elevenlabs.io/v1/convai/conversation?token=recovered',
          }),
          { status: 200 },
        ),
    );
    const sockets: OfflineConversationSocket[] = [];
    const adapter = createAdapter('elevenlabs', sessionId, {
      request: request as typeof fetch,
      createWebSocket: () => {
        const socket = new OfflineConversationSocket();
        sockets.push(socket);
        return socket as unknown as WebSocket;
      },
      getUserMedia: async () =>
        ({
          getTracks: () => [{ enabled: true, stop: vi.fn() }],
          getAudioTracks: () => [{ enabled: true, stop: vi.fn() }],
        }) as unknown as MediaStream,
      createAudioContext: () =>
        new OfflineAudioContext() as unknown as AudioContext,
    });

    expect(voiceProviderStore.state.provider).toBe('elevenlabs');
    expect(request).not.toHaveBeenCalled();
    expect(sockets).toHaveLength(0);
    await expect(
      adapter.connect({ tools: [], instructions: 'Use the UI tools.' }),
    ).rejects.toThrow(/connection failed/i);
    expect(request).not.toHaveBeenCalled();
    expect(sockets).toHaveLength(0);

    playgroundKeyStore.setState(() => ({
      apiKey: 'replacement-openai-key',
      elevenLabsApiKey: 'new-elevenlabs-key',
      elevenLabsAgentId: 'new-agent',
      elevenLabsVoiceId: 'new-voice',
      elevenLabsSetupReceipt: null,
      speechElevenLabsApiKey: null,
      speechElevenLabsVoiceId: null,
    }));
    expect(request).not.toHaveBeenCalled();
    expect(sockets).toHaveLength(0);

    await adapter.connect({ tools: [], instructions: 'Use the UI tools.' });
    expect(request).toHaveBeenCalledOnce();
    expect(String(request.mock.calls[0]?.[0])).toContain('agent_id=new-agent');
    expect(request.mock.calls[0]?.[1]).toMatchObject({
      headers: { 'xi-api-key': 'new-elevenlabs-key' },
    });
    expect(sockets[0]?.sent).toContainEqual(
      expect.objectContaining({
        conversation_config_override: {
          agent: { prompt: { prompt: 'Use the UI tools.' } },
          tts: { voice_id: 'new-voice' },
        },
      }),
    );
    await adapter.disconnect();
  });

  it('creates local ElevenLabs independent of OpenAI key mode', () => {
    vi.stubEnv('VITE_HOSTED', '0');
    vi.stubEnv('VITE_BROWSER_KEY_MODE', '1');
    vi.stubEnv('DEV', true);
    vi.stubGlobal('window', {
      location: { hostname: 'localhost', protocol: 'http:' },
    });
    playgroundKeyStore.setState(() => ({
      apiKey: 'openai-planning-key',
      elevenLabsApiKey: 'visitor-elevenlabs-key',
      elevenLabsAgentId: 'private-agent',
      elevenLabsVoiceId: 'shared-voice',
      elevenLabsSetupReceipt: null,
      speechElevenLabsApiKey: null,
      speechElevenLabsVoiceId: null,
    }));

    expect(createAdapter('elevenlabs', sessionId).constructor.name).toBe(
      'ElevenLabsAdapter',
    );
  });

  it.each([
    ['insecure non-loopback origin', '1', 'demo.example.com', 'http:'],
    ['insecure loopback production build', '0', 'localhost', 'http:'],
  ])(
    'refuses ElevenLabs bootstrap in %s without requesting a signed URL',
    (_reason, hosted, hostname, protocol) => {
      vi.stubEnv('VITE_HOSTED', hosted);
      vi.stubEnv('VITE_BROWSER_KEY_MODE', '0');
      vi.stubEnv('DEV', false);
      vi.stubGlobal('window', { location: { hostname, protocol } });
      playgroundKeyStore.setState(() => ({
        apiKey: 'openai-planning-key',
        elevenLabsApiKey: 'visitor-elevenlabs-key',
        elevenLabsAgentId: 'private-agent',
        elevenLabsVoiceId: 'shared-voice',
        elevenLabsSetupReceipt: null,
        speechElevenLabsApiKey: null,
        speechElevenLabsVoiceId: null,
      }));
      expect(() => createAdapter('elevenlabs', sessionId)).toThrow(
        /loopback HTTP/i,
      );
    },
  );

  it('builds a retained ElevenLabs adapter with incomplete setup without vendor work', async () => {
    vi.stubEnv('VITE_HOSTED', '0');
    vi.stubEnv('VITE_BROWSER_KEY_MODE', '0');
    vi.stubEnv('DEV', true);
    vi.stubGlobal('window', {
      location: { hostname: 'localhost', protocol: 'http:' },
    });
    playgroundKeyStore.setState(() => ({
      apiKey: null,
      elevenLabsApiKey: 'visitor-elevenlabs-key',
      elevenLabsAgentId: 'private-agent',
      elevenLabsVoiceId: 'shared-voice',
      elevenLabsSetupReceipt: null,
      speechElevenLabsApiKey: null,
      speechElevenLabsVoiceId: null,
    }));
    const request = vi.fn();
    const createWebSocket = vi.fn();

    const adapter = createAdapter('elevenlabs', sessionId, {
      request: request as typeof fetch,
      createWebSocket: createWebSocket as unknown as () => WebSocket,
    });

    expect(adapter.constructor.name).toBe('ElevenLabsAdapter');
    await expect(
      adapter.connect({ tools: [], instructions: 'Use the UI tools.' }),
    ).rejects.toThrow(/connection failed/i);
    expect(request).not.toHaveBeenCalled();
    expect(createWebSocket).not.toHaveBeenCalled();
  });

  it('builds a LiveKit adapter scoped to the session room', () => {
    vi.stubEnv('VITE_HOSTED', '0');
    vi.stubEnv('VITE_BROWSER_KEY_MODE', '0');

    createAdapter('livekit', sessionId);

    expect(constructed.liveKit).toHaveLength(1);
    expect(constructed.liveKit[0]).toMatchObject({
      roomName: 'maelstrom-session-1',
    });
    expect(constructed.openAI).toHaveLength(0);
    expect(constructed.live).toHaveLength(0);
  });

  it('builds the speech-native Live adapter for the live provider', () => {
    vi.stubEnv('VITE_HOSTED', '0');
    vi.stubEnv('VITE_BROWSER_KEY_MODE', '0');

    createAdapter('live', sessionId);

    expect(constructed.live).toHaveLength(1);
    expect(constructed.openAI).toHaveLength(0);
    expect(constructed.liveKit).toHaveLength(0);
  });

  it('builds an OpenAI Realtime adapter for the realtime provider', () => {
    vi.stubEnv('VITE_HOSTED', '0');
    vi.stubEnv('VITE_BROWSER_KEY_MODE', '0');

    createAdapter('realtime', sessionId);

    expect(constructed.openAI).toHaveLength(1);
    expect(constructed.live).toHaveLength(0);
    expect(constructed.liveKit).toHaveLength(0);
  });

  it('mints a server token for the session when the server owns the key', async () => {
    vi.stubEnv('VITE_HOSTED', '0');
    vi.stubEnv('VITE_BROWSER_KEY_MODE', '0');

    createAdapter('realtime', sessionId);
    expect(mint.server).not.toHaveBeenCalled();

    await constructed.openAI[0]?.options.mintToken();

    expect(mint.server).toHaveBeenCalledExactlyOnceWith(sessionId);
    expect(mint.browser).not.toHaveBeenCalled();
  });

  it('mints with the browser key in browser-key mode', async () => {
    vi.stubEnv('VITE_HOSTED', '0');
    vi.stubEnv('VITE_BROWSER_KEY_MODE', '1');

    createAdapter('realtime', sessionId);
    expect(mint.browser).not.toHaveBeenCalled();

    await constructed.openAI[0]?.options.mintToken();

    expect(mint.browser).toHaveBeenCalledOnce();
    expect(mint.server).not.toHaveBeenCalled();
  });
});

describe('prepareBrowserOpenAIVoice', () => {
  it('declines when the server owns the key', () => {
    vi.stubEnv('VITE_HOSTED', '0');
    vi.stubEnv('VITE_BROWSER_KEY_MODE', '0');
    selectVoiceProvider('realtime');

    expect(prepareBrowserOpenAIVoice()).toBe(false);
    expect(constructed.openAI).toHaveLength(0);
  });

  it('declines for the Live provider in browser-key mode', () => {
    vi.stubEnv('VITE_HOSTED', '1');
    selectVoiceProvider('live');

    expect(prepareBrowserOpenAIVoice()).toBe(false);
    expect(constructed.openAI).toHaveLength(0);
  });

  it.each(['live', 'livekit', 'realtime'] as const)(
    'prepares an explicit realtime provider synchronously despite global %s',
    (provider) => {
      vi.stubEnv('VITE_HOSTED', '1');
      voiceProviderStore.setState(() => ({ provider }));
      expect(prepareBrowserOpenAIVoice('realtime')).toBe(true);
      const prepared = constructed.openAI[0];
      expect(prepared?.activateAudioCalls).toBe(1);
      expect(createAdapter('realtime', sessionId)).toBe(prepared);
      expect(voiceProviderStore.state.provider).toBe(provider);
      expect(constructed.live).toHaveLength(0);
      expect(constructed.liveKit).toHaveLength(0);
    },
  );

  it('hands the prepared adapter to the next realtime session exactly once', () => {
    vi.stubEnv('VITE_HOSTED', '1');
    selectVoiceProvider('realtime');

    expect(prepareBrowserOpenAIVoice()).toBe(true);
    const prepared = constructed.openAI[0];
    expect(prepared?.activateAudioCalls).toBe(1);

    expect(createAdapter('realtime', sessionId)).toBe(prepared);
    expect(createAdapter('realtime', sessionId)).not.toBe(prepared);
    expect(constructed.openAI).toHaveLength(2);
  });

  it('keeps the prepared adapter for realtime while other providers build fresh ones', () => {
    vi.stubEnv('VITE_HOSTED', '1');
    selectVoiceProvider('realtime');

    expect(prepareBrowserOpenAIVoice()).toBe(true);
    const prepared = constructed.openAI[0];

    expect(createAdapter('livekit', sessionId)).not.toBe(prepared);
    expect(createAdapter('live', sessionId)).not.toBe(prepared);
    expect(constructed.liveKit).toHaveLength(1);
    expect(constructed.live).toHaveLength(1);

    expect(createAdapter('realtime', sessionId)).toBe(prepared);
    expect(constructed.openAI).toHaveLength(1);
  });

  it('reuses one prepared adapter when prepared twice before a session', () => {
    vi.stubEnv('VITE_HOSTED', '1');
    selectVoiceProvider('realtime');

    expect(prepareBrowserOpenAIVoice()).toBe(true);
    expect(prepareBrowserOpenAIVoice()).toBe(true);

    expect(constructed.openAI).toHaveLength(1);
    const prepared = constructed.openAI[0];
    expect(prepared?.activateAudioCalls).toBe(2);
    expect(createAdapter('realtime', sessionId)).toBe(prepared);
  });

  it('still reports success when unlocking audio rejects', async () => {
    vi.stubEnv('VITE_HOSTED', '1');
    selectVoiceProvider('realtime');
    constructed.activateAudioError = new Error('autoplay blocked');

    expect(prepareBrowserOpenAIVoice()).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 0));

    const prepared = constructed.openAI[0];
    expect(prepared?.activateAudioCalls).toBe(1);
    expect(createAdapter('realtime', sessionId)).toBe(prepared);
  });
});
