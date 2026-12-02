// @vitest-environment happy-dom

import { Orchestrator } from '@maelstrom-co/client';
import { createDevtools, type Devtools } from '@maelstrom-co/devtools';
import {
  SessionId as brandSessionId,
  type DiagnosticMetadata,
  type SessionId,
  ToolCallId,
} from '@maelstrom-co/protocol';
import {
  maelstromRealtime,
  type UseVoiceResult,
} from '@maelstrom-co/react-realtime';
import type {
  AdapterConnectOptions,
  RealtimeAdapterEvent,
  RealtimeGreetingAdapter,
  RealtimeProviderAdapter,
  ToolResult,
} from '@maelstrom-co/realtime';
import {
  type LiveTransportSnapshot,
  OpenAILiveAdapter,
} from '@maelstrom-co/realtime-openai-live';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { createMockConnector } from './__tests__/mock-connector';
import { demoVoiceOpening, LIVE_OPENING_INSTRUCTIONS } from './demo-voice';
import { diagnosticCapture } from './diagnostic-capture';
import {
  DEMO_VOICE_PROVIDERS,
  type DemoVoiceProvider,
  selectVoiceProvider,
  voiceProviderStore,
} from './voice-provider';

class Adapter implements RealtimeProviderAdapter {
  listeners = new Set<(event: RealtimeAdapterEvent) => void>();
  observations = { subscribe: () => () => {} };
  starts = 0;
  openings = 0;
  results: ToolResult[] = [];
  close = () => Promise.resolve();
  generatedOpening = {
    request: async () => {
      this.openings++;
    },
  };
  async connect(_options: AdapterConnectOptions) {
    this.starts++;
    this.emit({ type: 'state', state: 'connected' });
  }
  disconnect() {
    this.emit({ type: 'state', state: 'idle' });
    return this.close();
  }
  getAudioStreams() {
    return {};
  }
  injectGrounding() {}
  async sendToolResult(_id: ToolCallId, output: ToolResult) {
    this.results.push(output);
  }
  on(handler: (event: RealtimeAdapterEvent) => void) {
    this.listeners.add(handler);
    return () => {
      this.listeners.delete(handler);
    };
  }
  emit(event: RealtimeAdapterEvent) {
    for (const handler of this.listeners) handler(event);
  }
}

type Factory = (
  provider: DemoVoiceProvider,
  sessionId: SessionId,
) => RealtimeProviderAdapter;

const collectors = new Set<Devtools>();

/**
 * Mounts the demo's voice configuration on the public library extension, the
 * same way maelstrom.ts installs it, and drives it through useVoice().
 */
function mountDemoVoice(
  orchestrator: Orchestrator,
  factory: Factory,
  greeting = 'hello',
  failSessionAttach: () => boolean = () => false,
) {
  const diagnostics = createDevtools({
    capture: diagnosticCapture,
    maxActivityEvents: 1000,
  });
  diagnostics.attach(orchestrator);
  collectors.add(diagnostics);
  const sessions = new WeakMap<
    object,
    {
      readonly provider: DemoVoiceProvider;
      readonly providerInstanceId: string;
      readonly adapter: RealtimeProviderAdapter;
    }
  >();
  const hooks = maelstromRealtime({
    providers: DEMO_VOICE_PROVIDERS,
    initialProvider: () => voiceProviderStore.state.provider,
    createAdapter: ({ provider, sessionId }) => factory(provider, sessionId),
    opening: demoVoiceOpening(greeting),
    onSession: (session, context) => {
      if (failSessionAttach())
        throw new Error('fixture session construction failure');
      sessions.set(session, {
        provider: context.provider,
        providerInstanceId: context.instanceId,
        adapter: context.adapter,
      });
      return () => {
        sessions.delete(session);
      };
    },
  })({ useMaelstromContext: () => ({ orchestrator }) } as never);
  let latest: UseVoiceResult<DemoVoiceProvider> | undefined;
  function Probe() {
    latest = hooks.useVoice();
    return null;
  }
  render(<Probe />);
  const voice = () => {
    if (!latest) throw new Error('useVoice has not rendered');
    return latest;
  };
  const flush = () => act(async () => {});
  const run = async (operation: () => Promise<void>) => {
    await flush();
    await act(operation);
  };
  const details = () => {
    const found = sessions.get(voice().session);
    if (!found) throw new Error('session was not built by the demo wiring');
    return found;
  };
  return {
    voice,
    flush,
    get session() {
      return voice().session;
    },
    get provider() {
      return voice().provider;
    },
    get adapter() {
      return details().adapter;
    },
    get providerInstanceId() {
      return details().providerInstanceId;
    },
    diagnostics,
    get memory() {
      return voice().session.memory;
    },
    connect: () => run(() => voice().connect()),
    disconnect: () => run(() => voice().disconnect()),
    select: (provider: DemoVoiceProvider) =>
      run(() => voice().switchProvider(provider)),
  };
}

function newOrchestrator(connector = createMockConnector()) {
  return new Orchestrator(connector, { sessionId: brandSessionId() });
}

afterEach(() => {
  cleanup();
  for (const collector of collectors) collector.dispose();
  collectors.clear();
  diagnosticCapture.clear();
  selectVoiceProvider('realtime');
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it.each(['playing', 'ambiguous'] as const)(
  'does not introduce again when switching during a %s fixed greeting',
  async (phase) => {
    selectVoiceProvider('realtime');
    const orchestrator = newOrchestrator();
    await orchestrator.connect();
    vi.spyOn(orchestrator, 'addAssistantMessageAcknowledged').mockResolvedValue(
      'inserted',
    );
    const presentation = deferred();
    const dispatched = deferred();
    class GreetingAdapter extends Adapter implements RealtimeGreetingAdapter {
      activateAudio() {}
      async speakAssistantText(
        args: Parameters<RealtimeGreetingAdapter['speakAssistantText']>[0],
      ) {
        if (phase === 'playing') args.onPlaybackStart?.();
        dispatched.resolve();
        await presentation.promise;
        return 'accepted' as const;
      }
    }
    const fixed = new GreetingAdapter();
    const live = new Adapter();
    const voice = mountDemoVoice(orchestrator, (provider) =>
      provider === 'live' ? live : fixed,
    );
    await voice.connect();
    await dispatched.promise;
    await voice.select('live');
    await voice.connect();
    expect(live.openings).toBe(0);
    presentation.resolve();
    await voice.disconnect();
    orchestrator.dispose();
  },
);

it('does not present the fixed greeting after a Live opening in the same session', async () => {
  selectVoiceProvider('live');
  const orchestrator = newOrchestrator();
  await orchestrator.connect();
  const acknowledge = vi
    .spyOn(orchestrator, 'addAssistantMessageAcknowledged')
    .mockResolvedValue('inserted');
  const fixed = Object.assign(new Adapter(), {
    activateAudio() {},
    speakAssistantText: vi.fn(async () => 'accepted' as const),
  });
  const live = new Adapter();
  const voice = mountDemoVoice(orchestrator, (provider) =>
    provider === 'live' ? live : fixed,
  );
  await voice.connect();
  expect(live.openings).toBe(1);
  await voice.select('realtime');
  await voice.connect();
  expect(voice.session.greetingState).not.toBe('preparing');
  expect(fixed.speakAssistantText).not.toHaveBeenCalled();
  expect(acknowledge).not.toHaveBeenCalled();
  await voice.select('livekit');
  await voice.connect();
  expect(fixed.speakAssistantText).not.toHaveBeenCalled();
  await voice.disconnect();
  orchestrator.dispose();
});

it.each([
  'inert',
  'connection failure',
  'Engine wait',
  'history failure',
] as const)(
  'still introduces on Live after an %s Realtime selection',
  async (scenario) => {
    selectVoiceProvider('realtime');
    const orchestrator = newOrchestrator();
    const fixed = Object.assign(new Adapter(), {
      activateAudio() {},
      speakAssistantText: vi.fn(async () => 'accepted' as const),
    });
    const live = new Adapter();
    const voice = mountDemoVoice(orchestrator, (provider) =>
      provider === 'live' ? live : fixed,
    );
    if (scenario === 'connection failure') {
      vi.spyOn(fixed, 'connect').mockRejectedValue(
        new Error('fixture connect failure'),
      );
      await expect(voice.connect()).rejects.toThrow();
      expect(fixed.connect).toHaveBeenCalledTimes(1);
    } else if (scenario === 'Engine wait') {
      await voice.connect();
    } else if (scenario === 'history failure') {
      await orchestrator.connect();
      vi.spyOn(
        orchestrator,
        'addAssistantMessageAcknowledged',
      ).mockRejectedValue(new Error('fixture history failure'));
      await voice.connect();
      await vi.waitFor(() =>
        expect(voice.session.greetingState).toBe('settled'),
      );
    }
    expect(fixed.speakAssistantText).not.toHaveBeenCalled();
    await voice.select('live');
    await voice.connect();
    expect(live.openings).toBe(1);
    await voice.disconnect();
    orchestrator.dispose();
  },
);

it('retains a coherent disconnected session after factory failure and permits an unpaid retry', async () => {
  selectVoiceProvider('live');
  const orchestrator = newOrchestrator();
  const factory = vi.fn<Factory>(() => new Adapter());
  const voice = mountDemoVoice(orchestrator, factory);
  await voice.connect();
  const original = {
    session: voice.session,
    adapter: voice.adapter,
    id: voice.providerInstanceId,
  };
  factory.mockImplementationOnce(() => {
    throw new Error('fixture construction failure');
  });
  await expect(voice.select('realtime')).rejects.toThrow(
    'fixture construction failure',
  );
  expect(voice.provider).toBe('live');
  expect(voice.providerInstanceId).toBe(original.id);
  expect(voice.session).toBe(original.session);
  expect(voice.adapter).toBe(original.adapter);
  expect(voice.session.state).toBe('idle');
  await voice.select('realtime');
  expect(factory).toHaveBeenCalledTimes(3);
  expect(voice.provider).toBe('realtime');
  expect((voice.adapter as Adapter).starts).toBe(0);
  await voice.disconnect();
  orchestrator.dispose();
});

it('preserves fixed-provider retries when presentation reports not_started', async () => {
  selectVoiceProvider('realtime');
  const orchestrator = newOrchestrator();
  await orchestrator.connect();
  vi.spyOn(orchestrator, 'addAssistantMessageAcknowledged')
    .mockResolvedValueOnce('inserted')
    .mockResolvedValue('deduped');
  const fixed = Object.assign(new Adapter(), {
    activateAudio() {},
    speakAssistantText: vi.fn(async () => 'not_started' as const),
  });
  const voice = mountDemoVoice(orchestrator, () => fixed);
  for (let attempt = 1; attempt <= 2; attempt++) {
    await voice.connect();
    await vi.waitFor(() => expect(voice.session.greetingState).toBe('settled'));
    expect(fixed.speakAssistantText).toHaveBeenCalledTimes(attempt);
    await voice.flush();
    expect(voice.voice().assistantTranscript).toBeUndefined();
    await voice.disconnect();
  }
  orchestrator.dispose();
});

it('releases an uncommitted adapter if session construction fails', async () => {
  selectVoiceProvider('live');
  const orchestrator = newOrchestrator();
  const adapters: Adapter[] = [];
  let failNext = false;
  const voice = mountDemoVoice(
    orchestrator,
    () => {
      const adapter = new Adapter();
      vi.spyOn(adapter, 'disconnect');
      adapters.push(adapter);
      return adapter;
    },
    'hello',
    () => {
      const fail = failNext;
      failNext = false;
      return fail;
    },
  );
  const oldSession = voice.session;
  failNext = true;
  await expect(voice.select('realtime')).rejects.toThrow(
    'fixture session construction failure',
  );
  expect(adapters[1]?.disconnect).toHaveBeenCalledTimes(1);
  expect(adapters[1]?.listeners.size).toBe(0);
  expect(voice.provider).toBe('live');
  expect(voice.session).toBe(oldSession);
  await voice.select('realtime');
  expect(adapters).toHaveLength(3);
  expect(adapters.every((adapter) => adapter.starts === 0)).toBe(true);
  await voice.disconnect();
  orchestrator.dispose();
});

it.each(['end', 'switch'] as const)(
  'publishes the %s barrier before reentrant diagnostic subscribers run',
  async (action) => {
    selectVoiceProvider('live');
    const orchestrator = newOrchestrator();
    const factory = vi.fn<Factory>(() => new Adapter());
    const voice = mountDemoVoice(orchestrator, factory);
    await voice.connect();
    const teardown = deferred();
    (voice.adapter as Adapter).close = () => teardown.promise;
    const diagnostics = voice.diagnostics;
    let nestedEnd: Promise<void> | undefined;
    let nestedSwitch: Promise<void> | undefined;
    let settled = false;
    const unsubscribe = diagnostics.subscribe(() => {
      if (
        diagnostics.getSnapshot().activity.at(-1)?.kind !==
        'voice.session.disconnecting'
      )
        return;
      nestedEnd = voice.voice().disconnect();
      nestedSwitch = voice.voice().switchProvider('realtime');
      void nestedSwitch.then(() => {
        settled = true;
      });
    });
    const operation =
      action === 'end'
        ? voice.voice().disconnect()
        : voice.voice().switchProvider('realtime');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(settled).toBe(false);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(action === 'end' ? nestedEnd : nestedSwitch).toBe(operation);
    await act(async () => {
      teardown.resolve();
      await Promise.all([operation, nestedEnd, nestedSwitch]);
    });
    expect(factory).toHaveBeenCalledTimes(2);
    unsubscribe();
    await voice.disconnect();
    orchestrator.dispose();
  },
);

it('records the observed connection generation and distinguishes recreated provider instances', async () => {
  selectVoiceProvider('live');
  const orchestrator = newOrchestrator();
  const voice = mountDemoVoice(orchestrator, () => new Adapter());
  await voice.connect();
  await voice.disconnect();
  await voice.connect();
  const diagnostics = voice.diagnostics;
  await voice.select('realtime');
  await voice.select('live');
  await voice.connect();
  const starts = diagnostics
    .getSnapshot()
    .activity.filter((event) => event.kind === 'voice.session.started');
  expect(starts.map((event) => event.metadata.generation)).toEqual([1, 2, 1]);
  expect(starts[0]).toHaveProperty('metadata.providerInstanceId');
  expect(starts[1]?.metadata.providerInstanceId).toBe(
    starts[0]?.metadata.providerInstanceId,
  );
  expect(starts[2]?.metadata.providerInstanceId).not.toBe(
    starts[0]?.metadata.providerInstanceId,
  );
  await voice.disconnect();
  orchestrator.dispose();
});

it('retains bounded final and incomplete voice evidence across reconnect and provider replacement', async () => {
  selectVoiceProvider('live');
  const orchestrator = newOrchestrator();
  let finalization: 'confirmed' | 'incomplete' = 'confirmed';
  const voice = mountDemoVoice(orchestrator, (provider) => {
    if (provider !== 'live') return new Adapter();
    const adapter = new OpenAILiveAdapter({
      model: 'gpt-live-1.1',
      responses: { model: 'gpt-6-luna' },
      exchange: async () => {
        throw new Error('No network in this test');
      },
    });
    let snapshot: LiveTransportSnapshot = {
      generation: 0,
      state: 'idle',
      finalization: 'pending',
      playback: 'unavailable',
    };
    vi.spyOn(adapter, 'connect').mockImplementation(async () => {
      snapshot = {
        generation: snapshot.generation + 1,
        sessionId: `fixture-${snapshot.generation + 1}`,
        state: 'connected',
        finalization: 'pending',
        playback: 'accepted',
      };
    });
    vi.spyOn(adapter.generatedOpening, 'request').mockResolvedValue();
    vi.spyOn(adapter, 'disconnect').mockImplementation(async () => {
      snapshot = {
        ...snapshot,
        state: 'closed',
        finalization,
        usageSeconds: 7,
        ...(finalization === 'confirmed' ? { finalUsageSeconds: 7 } : {}),
        closedEvent: {
          type: 'session.closed',
          event_id: 'fixture',
          session: { instructions: 'private-final-config' },
        },
      };
    });
    vi.spyOn(adapter, 'getTransportSnapshot').mockImplementation(
      () => snapshot,
    );
    return adapter;
  });
  const diagnostics = voice.diagnostics;
  diagnosticCapture.start(
    'maelstrom',
    voice.memory.sessionId,
    voice.providerInstanceId,
  );
  expect(JSON.parse(diagnosticCapture.export()).metadata).toMatchObject({
    voiceModel: 'gpt-live-1.1',
    managedModel: 'gpt-6-luna',
    voiceModelSource: 'configured',
  });
  await voice.connect();
  await voice.disconnect();
  const first = diagnostics.getSnapshot().transportHistory[0];
  expect(first).toMatchObject({
    metadata: {
      provider: 'live',
      providerGeneration: 1,
      usageSeconds: 7,
      finalUsageSeconds: 7,
      finalization: 'confirmed',
    },
  });
  finalization = 'incomplete';
  await voice.connect();
  expect(
    diagnostics.getSnapshot().transportHistory.map((event) => event.metadata),
  ).toEqual([first?.metadata]);
  await voice.select('realtime');
  expect(diagnostics.getSnapshot().transportHistory).toHaveLength(2);
  expect(diagnostics.getSnapshot().transportHistory[1]?.metadata).toMatchObject(
    {
      providerGeneration: 2,
      finalization: 'incomplete',
      usageSeconds: 7,
    },
  );
  expect(
    diagnostics.getSnapshot().transportHistory[1]?.metadata.finalUsageSeconds,
  ).toBe(undefined);
  await voice.select('live');
  for (let index = 0; index < 20; index++) {
    await voice.connect();
    await voice.disconnect();
  }
  expect(diagnostics.getSnapshot().transportHistory).toHaveLength(16);
  expect(
    JSON.stringify(diagnostics.getSnapshot().transportHistory),
  ).not.toMatch(/private-final-config|closedEvent|instructions/);
  orchestrator.dispose();
});

it('serializes provider release without replacing the Engine session or duplicating a native opening', async () => {
  selectVoiceProvider('live');
  const orchestrator = newOrchestrator();
  const adapters: Adapter[] = [];
  const voice = mountDemoVoice(orchestrator, () => {
    const adapter = new Adapter();
    adapters.push(adapter);
    return adapter;
  });
  await voice.flush();
  await act(() =>
    Promise.all([voice.voice().connect(), voice.voice().connect()]),
  );
  expect(adapters[0]?.starts).toBe(1);
  expect(adapters[0]?.openings).toBe(1);
  let release!: () => void;
  adapters[0]!.close = () =>
    new Promise<void>((resolve) => {
      release = resolve;
    });
  const oldSession = voice.session;
  const switching = voice.voice().switchProvider('realtime');
  await voice.connect();
  expect(voice.voice().switching).toBe(true);
  expect(adapters).toHaveLength(1);
  await act(async () => {
    release();
    await switching;
  });
  expect(voice.session).not.toBe(oldSession);
  expect(voice.memory.sessionId).toBe(orchestrator.getConfig().sessionId);
  expect(voice.memory).toBe(oldSession.memory);
  expect(adapters[1]?.starts).toBe(0);
  await voice.select('live');
  await voice.connect();
  expect(adapters[2]?.openings).toBe(0);
  await voice.disconnect();
  orchestrator.dispose();
});

it('keeps submitted application outcomes after End voice and never delivers them to a replacement provider', async () => {
  selectVoiceProvider('live');
  const connector = createMockConnector();
  let settle!: () => void;
  const originalProcess = connector.process;
  connector.process = vi.fn(async (request) => {
    await new Promise<void>((resolve) => {
      settle = resolve;
    });
    return originalProcess(request);
  });
  const orchestrator = newOrchestrator(connector);
  await orchestrator.connect();
  const adapters: Adapter[] = [];
  const voice = mountDemoVoice(orchestrator, () => {
    const adapter = new Adapter();
    adapters.push(adapter);
    return adapter;
  });
  await voice.connect();
  const diagnostics = voice.diagnostics;
  const callId = ToolCallId('fixture-call');
  adapters[0]!.emit({
    type: 'tool_call',
    callId,
    name: 'submit_intent',
    argumentsJson: '{"intent":"Arrange the workspace"}',
  });
  await vi.waitFor(() => expect(connector.process).toHaveBeenCalledTimes(1));
  await voice.disconnect();
  await voice.select('livekit');
  settle();
  await vi.waitFor(() =>
    expect(voice.memory.getSnapshot().outcomes[0]?.status).toBe('completed'),
  );
  expect(adapters[1]?.results).toHaveLength(0);
  expect(
    diagnostics
      .getSnapshot()
      .activity.some((event) => event.kind === 'client.response.applied'),
  ).toBe(true);
  expect(
    diagnostics
      .getSnapshot()
      .activity.some(
        (event) =>
          event.kind === 'voice.tool.result' &&
          event.metadata.callId === callId,
      ),
  ).toBe(true);
  await voice.disconnect();
  orchestrator.dispose();
});

it('records a call and a result for every tool, stamped with the session generation', async () => {
  selectVoiceProvider('live');
  const orchestrator = newOrchestrator();
  await orchestrator.connect();
  const adapter = new Adapter();
  const voice = mountDemoVoice(orchestrator, () => adapter);
  await voice.connect();
  await voice.disconnect();
  await voice.connect();
  const diagnostics = voice.diagnostics;
  for (const name of ['submit_intent', 'get_ui_state', 'get_capabilities']) {
    adapter.emit({
      type: 'tool_call',
      callId: ToolCallId(`${name}-call`),
      name,
      argumentsJson: '{"intent":"Arrange the workspace"}',
    });
    await vi.waitFor(() =>
      expect(
        diagnostics
          .getSnapshot()
          .activity.find(
            (event) =>
              event.kind === 'voice.tool.result' &&
              event.metadata?.callId === `${name}-call`,
          ),
      ).toMatchObject({
        kind: 'voice.tool.result',
        metadata: { callId: `${name}-call` },
      }),
    );
  }
  const providerInstanceId = voice.providerInstanceId;
  const tools = diagnostics
    .getSnapshot()
    .activity.filter(
      (entry) =>
        entry.kind === 'voice.tool.called' ||
        entry.kind === 'voice.tool.result',
    )
    .map(({ kind, metadata }) => ({
      kind,
      callId: metadata.callId,
      tool: metadata.tool,
      ok: metadata.ok,
      generation: metadata.generation,
      providerInstanceId: metadata.providerInstanceId,
    }));
  expect(tools).toEqual(
    ['submit_intent', 'get_ui_state', 'get_capabilities'].flatMap((name) => [
      {
        kind: 'voice.tool.called',
        callId: `${name}-call`,
        tool: name,
        ok: undefined,
        generation: 2,
        providerInstanceId,
      },
      {
        kind: 'voice.tool.result',
        callId: `${name}-call`,
        tool: undefined,
        ok: true,
        generation: 2,
        providerInstanceId,
      },
    ]),
  );
  expect(
    diagnostics
      .getSnapshot()
      .activity.filter((entry) =>
        [
          'voice.session.started',
          'voice.session.connected',
          'voice.session.disconnecting',
          'voice.session.disconnected',
        ].includes(entry.kind),
      )
      .map((entry) => [entry.kind, entry.metadata.generation]),
  ).toEqual([
    ['voice.session.started', 1],
    ['voice.session.connected', 1],
    ['voice.session.disconnecting', 1],
    ['voice.session.disconnected', 1],
    ['voice.session.started', 2],
    ['voice.session.connected', 2],
  ]);
  await voice.disconnect();
  orchestrator.dispose();
});

it('captures tool calls, observations, and settled work under the identity of the session that produced them across a provider switch', async () => {
  selectVoiceProvider('live');
  const orchestrator = newOrchestrator();
  await orchestrator.connect();
  const adapters = {
    live: new Adapter(),
    realtime: Object.assign(new Adapter(), {
      activateAudio() {},
      speakAssistantText: async () => 'accepted' as const,
    }),
  };
  const voice = mountDemoVoice(orchestrator, (provider) =>
    provider === 'live' ? adapters.live : adapters.realtime,
  );
  await voice.flush();
  diagnosticCapture.start(
    'live',
    voice.memory.sessionId,
    voice.providerInstanceId,
  );
  const callTool = async (adapter: Adapter, callId: string) => {
    const applied = captured('client.response.applied').length;
    adapter.emit({
      type: 'tool_call',
      callId: ToolCallId(callId),
      name: 'submit_intent',
      argumentsJson: '{"intent":"Arrange the workspace"}',
    });
    await vi.waitFor(() =>
      expect(captured('client.response.applied')).toHaveLength(applied + 1),
    );
    await vi.waitFor(() =>
      expect(
        captured('voice.tool.result').some(
          (entry) => entry.metadata?.callId === callId,
        ),
      ).toBe(true),
    );
  };

  await voice.connect();
  const first = voice.providerInstanceId;
  await callTool(adapters.live, 'first-call');
  await voice.select('realtime');
  const second = voice.providerInstanceId;
  const switchedAt = capturedEvents().length;
  await voice.connect();
  await callTool(adapters.realtime, 'second-call');

  expect(second).not.toBe(first);
  expect(
    captured('voice.tool.called').map(({ metadata }) => ({
      callId: metadata?.callId,
      provider: metadata?.provider,
      providerInstanceId: metadata?.providerInstanceId,
      generation: metadata?.generation,
    })),
  ).toEqual([
    {
      callId: 'first-call',
      provider: 'live',
      providerInstanceId: first,
      generation: 1,
    },
    {
      callId: 'second-call',
      provider: 'realtime',
      providerInstanceId: second,
      generation: 1,
    },
  ]);
  const observations = captured('voice.observations');
  expect(
    observations.some((entry) => entry.metadata?.providerInstanceId === first),
  ).toBe(true);
  expect(
    capturedEvents()
      .slice(switchedAt)
      .filter((entry) => entry.kind === 'voice.observations')
      .map(({ metadata }) => [
        metadata?.provider,
        metadata?.providerInstanceId,
      ]),
  ).toEqual(expect.arrayContaining([['realtime', second]]));
  expect(
    capturedEvents()
      .slice(switchedAt)
      .some(
        (entry) =>
          entry.kind === 'voice.observations' &&
          entry.metadata?.providerInstanceId === first,
      ),
  ).toBe(false);
  expect(captured('client.response.applied').at(-1)).toMatchObject({
    sessionId: voice.memory.sessionId,
    metadata: { clientId: voice.diagnostics.getSnapshot().sessions[0]?.id },
  });
  await voice.disconnect();
  orchestrator.dispose();
});

function capturedEvents(): Array<{
  kind: string;
  sessionId?: string;
  metadata?: DiagnosticMetadata;
}> {
  return JSON.parse(diagnosticCapture.export()).events;
}

function captured(kind: string) {
  return capturedEvents().filter((entry) => entry.kind === kind);
}

it('asks Live to introduce Dayline as a planner powered by Maelstrom', () => {
  expect(LIVE_OPENING_INSTRUCTIONS).toBe(
    "Greet in English, briefly introducing yourself as Dayline, a daily planner powered by Maelstrom, and ask what the user would like to get done today. After that, follow the user's language.",
  );
  expect(demoVoiceOpening('unused')({ provider: 'live' } as never)).toEqual({
    generatedOpening: { instructions: LIVE_OPENING_INSTRUCTIONS },
  });
});
