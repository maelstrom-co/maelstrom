import { describe, expect, test } from 'bun:test';

import { ToolCallId } from '@maelstrom-co/protocol';
import type {
  AdapterConnectOptions,
  RealtimeAdapterEvent,
} from '@maelstrom-co/realtime';
import FakeTimers from '@sinonjs/fake-timers';

import { ElevenLabsAdapter } from './elevenlabs-adapter.js';

const connectOptions: AdapterConnectOptions = {
  tools: [
    {
      name: 'submit_intent',
      description: 'Submit intent',
      parametersJsonSchema: { type: 'object' },
    },
  ],
  instructions: 'Be helpful',
};

class FakeSocket extends EventTarget {
  readyState = 0;
  bufferedAmount = 0;
  readonly sent: string[] = [];
  open(): void {
    this.readyState = 1;
    this.dispatchEvent(new Event('open'));
  }
  receive(value: unknown): void {
    this.dispatchEvent(
      new MessageEvent('message', { data: JSON.stringify(value) }),
    );
  }
  send(value: string): void {
    this.sent.push(value);
  }
  close(): void {
    this.readyState = 3;
    this.dispatchEvent(new Event('close'));
  }
}

class FakeBufferSource {
  buffer: AudioBuffer | null = null;
  onended: (() => void) | null = null;
  stopped = 0;
  started = 0;
  connect(): void {}
  disconnect(): void {}
  start(): void {
    this.started++;
  }
  stop(): void {
    this.stopped++;
    this.onended?.();
  }
}

class FakeAudioContext extends EventTarget {
  state: AudioContextState = 'running';
  currentTime = 0;
  readonly destination = {} as AudioDestinationNode;
  readonly sources: FakeBufferSource[] = [];
  processor: ScriptProcessorNode | undefined;
  resumeOperation: () => Promise<void> = async () => {};
  closeOperation: () => Promise<void> = async () => {};
  async resume(): Promise<void> {
    await this.resumeOperation();
  }
  async close(): Promise<void> {
    await this.closeOperation();
    this.state = 'closed';
  }
  createMediaStreamDestination(): MediaStreamAudioDestinationNode {
    return {
      stream: fakeStream(),
      disconnect() {},
    } as unknown as MediaStreamAudioDestinationNode;
  }
  createMediaStreamSource(): MediaStreamAudioSourceNode {
    return {
      connect() {},
      disconnect() {},
    } as unknown as MediaStreamAudioSourceNode;
  }
  createScriptProcessor(): ScriptProcessorNode {
    this.processor = {
      onaudioprocess: null,
      connect() {},
      disconnect() {},
    } as unknown as ScriptProcessorNode;
    return this.processor;
  }
  createGain(): GainNode {
    return {
      gain: { value: 1 },
      connect() {},
      disconnect() {},
    } as unknown as GainNode;
  }
  createBuffer(
    _channels: number,
    length: number,
    sampleRate: number,
  ): AudioBuffer {
    const data = new Float32Array(length);
    return {
      duration: length / sampleRate,
      getChannelData: () => data,
    } as unknown as AudioBuffer;
  }
  createBufferSource(): AudioBufferSourceNode {
    const source = new FakeBufferSource();
    this.sources.push(source);
    return source as unknown as AudioBufferSourceNode;
  }
}

function fakeStream() {
  const track = {
    enabled: true,
    stopped: false,
    stop() {
      this.stopped = true;
    },
  };
  const stream = {
    getTracks: () => [track],
    getAudioTracks: () => [track],
  } as unknown as MediaStream;
  return { stream, track };
}

function createHarness(
  args: {
    readonly getUserMedia?: () => Promise<MediaStream>;
    readonly context?: FakeAudioContext;
    readonly url?: string;
  } = {},
) {
  const socket = new FakeSocket();
  const context = args.context ?? new FakeAudioContext();
  const adapter = new ElevenLabsAdapter({
    getSignedUrl: async () =>
      args.url ??
      'wss://api.elevenlabs.io/v1/convai/conversation?token=redacted-test-value',
    voiceId: 'visitor-voice',
    createWebSocket: () => {
      queueMicrotask(() => socket.open());
      return socket as unknown as WebSocket;
    },
    getUserMedia: args.getUserMedia ?? (async () => fakeStream().stream),
    createAudioContext: () => context as unknown as AudioContext,
  });
  return { adapter, socket, context };
}

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 30 && !predicate(); attempt++)
    await new Promise((resolve) => setTimeout(resolve, 0));
  expect(predicate()).toBe(true);
}

function metadataFrame() {
  return {
    type: 'conversation_initiation_metadata',
    conversation_initiation_metadata_event: {
      conversation_id: 'conversation-test',
      user_input_audio_format: 'pcm_16000',
      agent_output_audio_format: 'pcm_16000',
    },
  };
}

test('synchronous cancellation does not bootstrap and a reentrant rejected bootstrap stays sanitized', async () => {
  let bootstrapCalls = 0;
  const adapter = new ElevenLabsAdapter({
    getSignedUrl: () => {
      bootstrapCalls++;
      void adapter.disconnect();
      return Promise.reject(new Error('xi-api-key=bootstrap-secret-canary'));
    },
    voiceId: 'visitor-voice',
  });
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown): void => {
    unhandled.push(reason);
  };
  process.on('unhandledRejection', onUnhandled);
  try {
    await expect(adapter.connect(connectOptions)).rejects.toThrow('superseded');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(bootstrapCalls).toBe(1);
    expect(unhandled).toEqual([]);

    let canceledBootstrapCalls = 0;
    const canceled = new ElevenLabsAdapter({
      getSignedUrl: async () => {
        canceledBootstrapCalls++;
        throw new Error('must not bootstrap after connecting cancellation');
      },
      voiceId: 'visitor-voice',
    });
    let cancellation!: Promise<void>;
    canceled.on((event) => {
      if (event.type === 'state' && event.state === 'connecting')
        cancellation = canceled.disconnect();
    });
    await expect(canceled.connect(connectOptions)).rejects.toThrow(
      'superseded',
    );
    await cancellation;
    expect(canceledBootstrapCalls).toBe(0);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('disconnect aborts startup and closes the socket before metadata arrives', async () => {
  const { adapter, socket } = createHarness();
  const connecting = adapter.connect(connectOptions);
  await waitFor(() => socket.sent.length === 1);
  expect(JSON.parse(socket.sent[0] ?? '{}')).toMatchObject({
    type: 'conversation_initiation_client_data',
    conversation_config_override: { tts: { voice_id: 'visitor-voice' } },
  });
  await adapter.disconnect();
  await expect(connecting).rejects.toThrow('superseded');
  expect(socket.readyState).toBe(3);
});

test('successful fake conversation sends native microphone, ping and correlated tool envelopes', async () => {
  const { adapter, socket, context } = createHarness();
  const events: RealtimeAdapterEvent[] = [];
  adapter.on((event) => events.push(event));
  const connecting = adapter.connect(connectOptions);
  await waitFor(() => socket.sent.length === 1);
  socket.receive(metadataFrame());
  await connecting;

  socket.receive({ type: 'ping', ping_event: { event_id: 17, ping_ms: 20 } });
  expect(JSON.parse(socket.sent.at(-1) ?? '{}')).toEqual({
    type: 'pong',
    event_id: 17,
  });

  socket.receive({
    type: 'client_tool_call',
    client_tool_call: {
      tool_call_id: '   ',
      tool_name: 'submit_intent',
      parameters: { intent: 'invalid' },
    },
  });
  expect(events.filter((event) => event.type === 'tool_call')).toHaveLength(0);
  socket.receive({
    type: 'client_tool_call',
    client_tool_call: {
      tool_call_id: 'native-call-1',
      tool_name: 'submit_intent',
      parameters: { intent: 'open calendar' },
      event_id: 18,
    },
  });
  expect(events).toContainEqual({
    type: 'tool_call',
    callId: ToolCallId('native-call-1'),
    name: 'submit_intent',
    argumentsJson: '{"intent":"open calendar"}',
  });
  await adapter.sendToolResult(ToolCallId('native-call-1'), {
    ok: true,
    summary: 'Calendar opened',
  });
  expect(JSON.parse(socket.sent.at(-1) ?? '{}')).toEqual({
    type: 'client_tool_result',
    tool_call_id: 'native-call-1',
    result: '{"ok":true,"summary":"Calendar opened"}',
    is_error: false,
  });

  socket.receive({
    type: 'audio',
    audio_event: { event_id: 3, audio_base_64: 'AQIDBA==' },
  });
  expect(context.sources).toHaveLength(1);
  socket.receive({ type: 'interruption', interruption_event: { event_id: 4 } });
  expect(context.sources[0]?.stopped).toBe(1);
  socket.receive({
    type: 'audio',
    audio_event: { event_id: 3, audio_base_64: 'AQIDBA==' },
  });
  expect(context.sources).toHaveLength(1);
  socket.receive({
    type: 'audio',
    audio_event: { event_id: 4, audio_base_64: 'AQIDBA==' },
  });
  expect(context.sources).toHaveLength(2);

  const capture = context.processor?.onaudioprocess;
  expect(capture).toBeTypeOf('function');
  if (capture && context.processor)
    capture.call(context.processor, {
      inputBuffer: {
        sampleRate: 16_000,
        getChannelData: () => new Float32Array([0.5, -0.5]),
      },
    } as unknown as AudioProcessingEvent);
  const audioMessage = JSON.parse(socket.sent.at(-1) ?? '{}') as Record<
    string,
    unknown
  >;
  expect(Object.keys(audioMessage)).toEqual(['user_audio_chunk']);
  expect(typeof audioMessage.user_audio_chunk).toBe('string');

  const transcriptFragments: unknown[] = [];
  adapter.observations.subscribe((observation) =>
    transcriptFragments.push(observation),
  );
  socket.receive({
    type: 'user_transcript',
    user_transcription_event: {
      user_transcript: 'open calendar',
      event_id: 23,
    },
  });
  socket.receive({
    type: 'agent_response',
    agent_response_event: { agent_response: 'Calendar opened', event_id: 24 },
  });
  socket.receive({
    type: 'agent_response_correction',
    agent_response_correction_event: {
      original_agent_response: 'Calendar opened',
      corrected_agent_response: 'Calendar opened correctly',
      event_id: 25,
    },
  });
  expect(events).toContainEqual({
    type: 'transcript',
    role: 'user',
    text: 'open calendar',
    final: true,
  });
  expect(events).toContainEqual({
    type: 'transcript',
    role: 'assistant',
    text: 'Calendar opened',
    final: true,
  });
  const assistantFragments = transcriptFragments
    .map((observation) =>
      typeof observation === 'object' &&
      observation !== null &&
      'fragment' in observation
        ? observation.fragment
        : undefined,
    )
    .filter(
      (fragment) =>
        typeof fragment === 'object' &&
        fragment !== null &&
        'role' in fragment &&
        fragment.role === 'assistant',
    );
  expect(assistantFragments).toHaveLength(2);
  expect(assistantFragments.at(-1)).toMatchObject({
    id: 'elevenlabs-agent-24',
    text: 'Calendar opened correctly',
    final: true,
  });
  await adapter.disconnect();
});

test('expired assistant response correlations are evicted from transcript tracking', async () => {
  const { adapter, socket } = createHarness();
  const fragments: unknown[] = [];
  adapter.observations.subscribe((observation) => fragments.push(observation));
  const connecting = adapter.connect(connectOptions);
  await waitFor(() => socket.sent.length === 1);
  socket.receive(metadataFrame());
  await connecting;

  for (let eventId = 0; eventId < 257; eventId++)
    socket.receive({
      type: 'agent_response',
      agent_response_event: {
        agent_response: `response-${eventId}`,
        event_id: eventId,
      },
    });
  socket.receive({
    type: 'agent_response',
    agent_response_event: {
      agent_response: 'response-256',
      event_id: 257,
    },
  });
  const observationCount = fragments.length;
  for (const original of ['response-0', 'response-256'])
    socket.receive({
      type: 'agent_response_correction',
      agent_response_correction_event: {
        original_agent_response: original,
        corrected_agent_response: `corrected ${original}`,
        event_id: 1000,
      },
    });
  expect(fragments).toHaveLength(observationCount);
  await adapter.disconnect();
});

test('muting does not survive reconnect on the same adapter', async () => {
  const sockets = [new FakeSocket(), new FakeSocket()];
  const contexts = [new FakeAudioContext(), new FakeAudioContext()];
  const microphones = [fakeStream(), fakeStream()];
  let socketIndex = 0;
  let contextIndex = 0;
  let microphoneIndex = 0;
  const adapter = new ElevenLabsAdapter({
    getSignedUrl: async () =>
      'wss://api.elevenlabs.io/v1/convai/conversation?token=redacted-test-value',
    voiceId: 'visitor-voice',
    createWebSocket: () => {
      const socket = sockets[socketIndex++];
      if (!socket) throw new Error('No fake socket remains');
      queueMicrotask(() => socket.open());
      return socket as unknown as WebSocket;
    },
    getUserMedia: async () => {
      const mic = microphones[microphoneIndex++];
      if (!mic) throw new Error('No fake microphone remains');
      return mic.stream;
    },
    createAudioContext: () => {
      const context = contexts[contextIndex++];
      if (!context) throw new Error('No fake context remains');
      return context as unknown as AudioContext;
    },
  });
  const first = adapter.connect(connectOptions);
  await waitFor(() => sockets[0]?.sent.length === 1);
  sockets[0]?.receive(metadataFrame());
  await first;
  adapter.inputControl?.setInputEnabled(false);
  await adapter.disconnect();
  expect(microphones[0]?.track.enabled).toBe(false);

  const second = adapter.connect(connectOptions);
  await waitFor(() => sockets[1]?.sent.length === 1);
  sockets[1]?.receive(metadataFrame());
  await second;
  expect(microphones[1]?.track.enabled).toBe(true);
  expect(contexts[1]?.processor?.onaudioprocess).toBeTypeOf('function');
  await adapter.disconnect();
});

test('startup output plays before permission resolves; fatal socket loss retires late microphone access', async () => {
  let resolvePermission!: (stream: MediaStream) => void;
  const permission = new Promise<MediaStream>((resolve) => {
    resolvePermission = resolve;
  });
  const mic = fakeStream();
  const { adapter, socket, context } = createHarness({
    getUserMedia: () => permission,
  });
  const connecting = adapter.connect(connectOptions);
  const failedConnection = connecting.then(
    () => 'connected',
    (error: Error) => error.message,
  );
  await waitFor(() => socket.sent.length === 1);
  socket.receive(metadataFrame());
  await waitFor(() => adapter.getAudioStreams().playback !== undefined);
  socket.receive({
    type: 'audio',
    audio_event: { event_id: 1, audio_base_64: 'AQIDBA==' },
  });
  expect(context.sources).toHaveLength(1);
  socket.close();
  expect(await failedConnection).toContain('superseded');
  resolvePermission(mic.stream);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(mic.track.stopped).toBe(true);
});

test('a microphone grant that arrives after the startup deadline is stopped', async () => {
  const clock = FakeTimers.install();
  let resolvePermission!: (stream: MediaStream) => void;
  let requestedPermission = false;
  const permission = new Promise<MediaStream>((resolve) => {
    resolvePermission = resolve;
  });
  const mic = fakeStream();
  const { adapter, socket } = createHarness({
    getUserMedia: () => {
      requestedPermission = true;
      return permission;
    },
  });
  try {
    const connecting = adapter.connect(connectOptions);
    const outcome = connecting.then(
      () => 'connected',
      (error: Error) => error.message,
    );
    for (let i = 0; i < 12 && socket.sent.length === 0; i++) {
      clock.runMicrotasks();
      await Promise.resolve();
    }
    expect(socket.sent).toHaveLength(1);
    socket.receive(metadataFrame());
    for (let i = 0; i < 12 && !requestedPermission; i++) {
      clock.runMicrotasks();
      await Promise.resolve();
    }
    expect(requestedPermission).toBe(true);
    await clock.tickAsync(15_000);
    expect(await outcome).toBe('ElevenLabs connection failed');
    resolvePermission(mic.stream);
    await Promise.resolve();
    await Promise.resolve();
    expect(mic.track.stopped).toBe(true);
  } finally {
    clock.uninstall();
  }
});

test('a blocked context is observable before startup resume settles and recovers on a user gesture', async () => {
  const pendingResumes: Array<() => void> = [];
  const context = new FakeAudioContext();
  context.state = 'suspended';
  context.resumeOperation = () =>
    new Promise<void>((resolve) => {
      pendingResumes.push(resolve);
    });
  const { adapter, socket } = createHarness({ context });
  let playbackChanges = 0;
  adapter.playbackControl?.subscribe(() => playbackChanges++);
  const connecting = adapter.connect(connectOptions);
  await waitFor(() => socket.sent.length === 1);
  socket.receive(metadataFrame());
  await waitFor(() => playbackChanges > 0);
  expect(adapter.playbackControl?.isBlocked()).toBe(true);
  const recovered = adapter.playbackControl?.resume();
  context.state = 'running';
  for (const resolve of pendingResumes) resolve();
  await recovered;
  await connecting;
  expect(adapter.playbackControl?.isBlocked()).toBe(false);
  await adapter.disconnect();
});

test('a failed attempt cannot emit a stale error after its deferred cleanup and a replacement', async () => {
  let finishOldClose!: () => void;
  let oldCloseStarted = false;
  const oldContext = new FakeAudioContext();
  oldContext.closeOperation = () =>
    new Promise<void>((resolve) => {
      oldCloseStarted = true;
      finishOldClose = resolve;
    });
  const contexts = [oldContext, new FakeAudioContext()];
  const sockets: FakeSocket[] = [];
  let micCalls = 0;
  const adapter = new ElevenLabsAdapter({
    getSignedUrl: async () =>
      'wss://api.elevenlabs.io/v1/convai/conversation?token=redacted-test-value',
    voiceId: 'visitor-voice',
    createWebSocket: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      queueMicrotask(() => socket.open());
      return socket as unknown as WebSocket;
    },
    getUserMedia: () =>
      ++micCalls === 1
        ? Promise.reject(new Error('mic startup failed'))
        : Promise.resolve(fakeStream().stream),
    createAudioContext: () => contexts.shift() as unknown as AudioContext,
  });
  const events: RealtimeAdapterEvent[] = [];
  adapter.on((event) => events.push(event));
  const failed = adapter.connect(connectOptions);
  const failure = failed.then(
    () => 'connected',
    (error: Error) => error.message,
  );
  await waitFor(() => sockets[0]?.sent.length === 1);
  sockets[0]?.receive(metadataFrame());
  await waitFor(() => oldCloseStarted);

  await adapter.disconnect();
  const replacement = adapter.connect(connectOptions);
  await waitFor(() => sockets[1]?.sent.length === 1);
  sockets[1]?.receive(metadataFrame());
  await replacement;
  finishOldClose();
  expect(await failure).toContain('superseded');
  expect(events.filter((event) => event.type === 'error')).toEqual([]);
  expect(events.filter((event) => event.type === 'state').at(-1)).toEqual({
    type: 'state',
    state: 'connected',
  });
  await adapter.disconnect();
});

test('old AudioContext cleanup cannot clear a successor connection', async () => {
  let finishOldClose!: () => void;
  const oldContext = new FakeAudioContext();
  oldContext.closeOperation = () =>
    new Promise<void>((resolve) => {
      finishOldClose = resolve;
    });
  const socketQueue: FakeSocket[] = [];
  const contextQueue = [oldContext, new FakeAudioContext()];
  const lifecycle: string[] = [];
  const adapter = new ElevenLabsAdapter({
    getSignedUrl: async () =>
      'wss://api.elevenlabs.io/v1/convai/conversation?token=redacted-test-value',
    voiceId: 'visitor-voice',
    createWebSocket: () => {
      const socket = new FakeSocket();
      socketQueue.push(socket);
      queueMicrotask(() => socket.open());
      return socket as unknown as WebSocket;
    },
    getUserMedia: async () => fakeStream().stream,
    createAudioContext: () => contextQueue.shift() as unknown as AudioContext,
  });
  adapter.on((event) => {
    if (event.type === 'state') lifecycle.push(event.state);
  });
  const first = adapter.connect(connectOptions);
  await waitFor(() => socketQueue[0]?.sent.length === 1);
  socketQueue[0]?.receive(metadataFrame());
  await first;

  const disconnecting = adapter.disconnect();
  await waitFor(() => finishOldClose !== undefined);
  const second = adapter.connect(connectOptions);
  await waitFor(() => socketQueue[1]?.sent.length === 1);
  socketQueue[1]?.receive(metadataFrame());
  await second;
  finishOldClose();
  await disconnecting;
  expect(lifecycle.at(-1)).toBe('connected');

  socketQueue[1]?.receive({
    type: 'client_tool_call',
    client_tool_call: {
      tool_call_id: 'successor-call',
      tool_name: 'submit_intent',
      parameters: { intent: 'still active' },
      event_id: 1,
    },
  });
  await adapter.sendToolResult(ToolCallId('successor-call'), {
    ok: true,
    summary: 'Settled',
  });
  expect(JSON.parse(socketQueue[1]?.sent.at(-1) ?? '{}')).toMatchObject({
    tool_call_id: 'successor-call',
  });
  await adapter.disconnect();
});

describe('ElevenLabsAdapter safety boundaries', () => {
  test('requires a nonempty fixed voice override', () => {
    expect(
      () =>
        new ElevenLabsAdapter({
          getSignedUrl: async () =>
            'wss://api.elevenlabs.io/v1/convai/conversation?token=test',
          voiceId: '  ',
        }),
    ).toThrow('voiceId must not be empty');
  });

  test('never passes bootstrap errors containing credentials to the caller', async () => {
    const adapter = new ElevenLabsAdapter({
      getSignedUrl: async () => {
        throw new Error('xi-api-key=credential-canary');
      },
      voiceId: 'visitor-voice',
    });
    await expect(adapter.connect(connectOptions)).rejects.toMatchObject({
      message: 'ElevenLabs connection failed',
      cause: undefined,
    });
  });
});
