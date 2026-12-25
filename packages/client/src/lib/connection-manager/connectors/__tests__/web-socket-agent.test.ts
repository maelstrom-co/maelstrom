import {
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  spyOn,
  test,
} from 'bun:test';

import {
  AGENT_WIRE_VERSION,
  ActionName,
  type AgentEvent,
  type AgentUiChangeEvent,
  type AgentUiSettlement,
  AgentEventMessage,
  CallId,
  ChangeId,
  type ChartRequestMessage,
  ChartRequestSchema,
  decodeClientEnvelope,
  EngineErrorMessage,
  err,
  InstanceId,
  isErr,
  MessageId,
  ok,
  RunId,
  SessionId,
  tilingLeafToken,
  type TilingLayout,
  VariantName,
  type VesselDefinition,
} from '@maelstrom-co/protocol';
import FakeTimers from '@sinonjs/fake-timers';

import { flushMicrotasks } from '../../../../../test-utils/async-utils.js';
import { createMockConnector } from '../../../../../test-utils/connector-mocks.js';
import {
  createMockEmptyResponse,
  createMockResponse,
  createMockResponseVessel,
} from '../../../../../test-utils/mocks.js';
import { Orchestrator } from '../../../orchestrator/orchestrator.js';
import type { OrchestratorOptionsBase } from '../../../orchestrator/orchestrator.types.js';
import { consumeChartRequestPreparationFailure } from '../../connector.types.js';
import { WebSocketConnector } from '../web-socket-connector.js';
import { buildEnvelope, connectAndOpen } from './connector-test-helpers.js';
import { FakeWebSocket, installFakeWebSocket } from './fake-websocket.js';

const sessionId = SessionId('native-browser');
const runId = RunId('first-run');
const changeId = ChangeId('first-change');
const resizedDimensions = { columns: 17, rows: 9 };
const pendingMutation = {
  type: 'vessel_mutation',
  instanceId: InstanceId('entry'),
  changes: 'Entry changed externally',
} as const;
let restore: () => void;
const clients: Orchestrator[] = [];

beforeEach(() => {
  restore = installFakeWebSocket();
});
afterEach(async () => {
  for (const client of clients.splice(0)) await client.dispose();
  restore();
});

function input(socket: FakeWebSocket, index: number) {
  const decoded = decodeClientEnvelope(socket.sent[index]);
  if (isErr(decoded)) throw decoded.error;
  expect(decoded.value.type).toBe('client.agent.input');
  if (decoded.value.type !== 'client.agent.input')
    throw new Error('Wrong route');
  return decoded.value.input;
}

function emit(socket: FakeWebSocket, event: AgentEvent) {
  if (event.type === 'ui_change') changesBySocket.set(socket, event);
  socket.emitJson(AgentEventMessage({ sessionId, event }));
}

const changesBySocket = new WeakMap<FakeWebSocket, AgentUiChangeEvent>();

async function setup(
  timeout = 30_000,
  vessel = createMockResponseVessel('create'),
  {
    utterance = false,
    ...options
  }: Pick<OrchestratorOptionsBase, 'agentRunStaleTimeoutMs' | 'intentQueue'> & {
    utterance?: boolean;
  } = {},
) {
  const connector = new WebSocketConnector({
    url: 'ws://test',
    ...(utterance ? {} : { protocol: 'agent' }),
    timeout,
  });
  const client = new Orchestrator(connector, {
    sessionId,
    vessels: [vessel],
    ...options,
  });
  clients.push(client);
  const connecting = client.connect();
  await flushMicrotasks();
  const socket = FakeWebSocket.instances.at(-1);
  if (!socket) throw new Error('Socket missing');
  socket.emitOpen();
  await connecting;
  return { client, connector, socket };
}

function acceptUtterance(socket: FakeWebSocket) {
  const utterance = input(socket, 0);
  if (utterance.type !== 'utterance') throw new Error('Expected an utterance');
  emit(socket, {
    type: 'accepted',
    version: AGENT_WIRE_VERSION,
    inputId: utterance.inputId,
    runId,
    disposition: 'ui_only',
    ack: 'Working',
  });
  return utterance;
}

function accept(socket: FakeWebSocket, index = 0, run = runId) {
  const request = input(socket, index);
  if (request.type !== 'chart_request')
    throw new Error('Expected planning request');
  emit(socket, {
    type: 'accepted',
    version: AGENT_WIRE_VERSION,
    inputId: request.inputId,
    runId: run,
    disposition: 'ui_only',
    ack: 'Working',
  });
  return request;
}

function finish(
  socket: FakeWebSocket,
  code?: string,
  run = runId,
  undispatched = false,
  goals: AgentUiSettlement['goals'] = [],
) {
  const frames = socket.sent.flatMap((data) => {
    const decoded = decodeClientEnvelope(data);
    if (isErr(decoded)) throw decoded.error;
    return decoded.value.type === 'client.agent.input'
      ? [decoded.value.input]
      : [];
  });
  const request = frames.filter((frame) => frame.type !== 'ui_applied').at(-1);
  const change = changesBySocket.get(socket);
  const ack = frames.filter((frame) => frame.type === 'ui_applied').at(-1);
  let uiSettlement: AgentUiSettlement | undefined;
  if (
    request &&
    (undispatched || (ack?.status === 'failed' && code === 'planning_failed'))
  )
    uiSettlement = {
      inputId: request.inputId,
      application: { status: 'not_dispatched' },
      goals,
      continuation: 'safe',
    };
  else if (request && change && code === 'ui_ack_timeout')
    uiSettlement = {
      inputId: request.inputId,
      application: { status: 'unknown', changeId: change.changeId },
      goals,
      continuation: 'fenced',
    };
  else if (request && ack) {
    const status =
      code === 'ui_apply_failed'
        ? 'failed'
        : code === 'ui_apply_unknown'
          ? 'unknown'
          : ack.status;
    uiSettlement = {
      inputId: request.inputId,
      application: {
        status,
        changeId: ack.changeId,
        acknowledgment: {
          id: ack.acknowledgmentId,
          actions:
            status === 'failed' ? [] : ack.actionOutcomes.map(({ ok }) => ok),
        },
      },
      goals,
      continuation: status === 'unknown' ? 'fenced' : 'safe',
    };
  }
  emit(socket, {
    type: 'finished',
    version: AGENT_WIRE_VERSION,
    runId: run,
    ok: !code,
    reason: code ? 'error' : 'completed',
    reply: 'Done',
    ...(code ? { code, error: code } : {}),
    ...(uiSettlement ? { uiSettlement } : {}),
    metrics: {
      turns: 0,
      toolCalls: { requested: 0, admitted: 0 },
      elapsedMs: 10,
      inputTokens: 0,
      outputTokens: 0,
    },
  });
}

const planningError = {
  type: 'error',
  version: AGENT_WIRE_VERSION,
  runId,
  changeId,
  code: 'ProviderError',
  error: 'The Planner could not complete.',
} as const satisfies AgentEvent;

const loopEvent = { version: AGENT_WIRE_VERSION, runId } as const;
const toolEvent = {
  ...loopEvent,
  turnId: 'loop-turn',
  callId: CallId('lookup'),
  name: 'lookup',
};
const loopEvents = [
  { ...loopEvent, type: 'started' },
  { ...toolEvent, type: 'tool_call' },
  { ...toolEvent, type: 'tool_result', ok: true, summary: 'Looked up entry.' },
] as const satisfies readonly AgentEvent[];

function vesselWithTransition(): VesselDefinition {
  const original = createMockResponseVessel('create');
  const initial = original.variants.default;
  return {
    ...original,
    variants: {
      default: {
        ...initial,
        actions: [{ ...initial.actions[0], transitionsTo: 'written' }],
      },
      written: { ...initial, actions: [] },
    },
  };
}

describe('native browser application', () => {
  test('a failed terminal claiming an unconfirmed screen cannot admit a dependent Chart request', async () => {
    const { client, socket } = await setup();
    const ticket = client.enqueueIntent('First request');
    await flushMicrotasks();
    const request = accept(socket);
    const dependent = client.enqueueIntent('Dependent request');
    emit(socket, {
      type: 'finished',
      version: AGENT_WIRE_VERSION,
      runId,
      ok: false,
      reason: 'error',
      screenUnconfirmed: true,
      code: 'opaque_diagnostic',
      metrics: {
        turns: 0,
        elapsedMs: 1,
        inputTokens: 0,
        outputTokens: 0,
        toolCalls: { requested: 0, admitted: 0 },
      },
      uiSettlement: {
        inputId: request.inputId,
        application: { status: 'not_dispatched' },
        goals: [],
        continuation: 'safe',
      },
    });
    await ticket.result;
    await flushMicrotasks();
    expect(socket.sent).toHaveLength(1);
    expect(dependent.store.state.status).toBe('unknown');
    expect(await ticket.result).not.toHaveProperty('agentOutcome');
  });

  test.each(['same change', 'unrelated change'] as const)(
    'utterance application correlates a diagnostic for the %s before reporting a screen',
    async (scope) => {
      const { client, socket } = await setup(
        30_000,
        createMockResponseVessel('create'),
        {
          utterance: true,
          agentRunStaleTimeoutMs: Infinity,
        },
      );
      const write = mock(() => ok(undefined));
      client.commandProcessor.registerRunner(InstanceId('entry'), {
        create: write,
      });
      const first = client.sendMessage('Write once', { source: 'voice' });
      acceptUtterance(socket);
      emit(socket, {
        type: 'ui_change',
        version: AGENT_WIRE_VERSION,
        runId,
        changeId,
        response: createMockResponse(first.inputId, 'entry', 'create'),
      });
      await flushMicrotasks();
      expect(input(socket, 1)).toMatchObject({
        type: 'ui_applied',
        status: 'applied',
      });
      emit(socket, {
        type: 'error',
        version: AGENT_WIRE_VERSION,
        runId,
        changeId:
          scope === 'same change' ? changeId : ChangeId('unrelated-change'),
        code: 'opaque_diagnostic',
        error: 'The application could not be confirmed.',
      });
      const observed = mock();
      void first.result.then(observed);
      finish(socket);
      await flushMicrotasks();
      expect(observed).toHaveBeenCalledTimes(1);
      const result = await first.result;
      if (scope === 'same change') {
        expect(result).toMatchObject({
          status: 'lost',
          inputId: first.inputId,
        });
        expect(result).not.toHaveProperty('outcome');
      } else {
        expect(result).toMatchObject({
          status: 'finished',
          outcome: { settledScreen: { layout: { type: 'tiling' } } },
        });
      }
      expect(write).toHaveBeenCalledTimes(1);
      expect(socket.sent).toHaveLength(2);
    },
  );

  test.each(['confirmed timeout', 'unconfirmed success'] as const)(
    'a %s keeps the run settled and stops blocking silence timers after its Action',
    async (ending) => {
      const clock = FakeTimers.install({
        toFake: ['setTimeout', 'clearTimeout'],
      });
      const gate = Promise.withResolvers<void>();
      try {
        const { client, socket } = await setup(
          30_000,
          createMockResponseVessel('create'),
          {
            utterance: true,
            agentRunStaleTimeoutMs: 100,
          },
        );
        const write = mock(async () => {
          await gate.promise;
          return ok(undefined);
        });
        client.commandProcessor.registerRunner(InstanceId('entry'), {
          create: write,
        });
        const localChange = mock();
        client.agent.events.on('ui_change', localChange);
        const unknown = mock();
        client.agent.events.on('terminal_unconfirmed', unknown);
        const first = client.sendMessage('Write slowly');
        acceptUtterance(socket);
        emit(socket, {
          type: 'ui_change',
          version: AGENT_WIRE_VERSION,
          runId,
          changeId,
          response: createMockResponse(first.inputId, 'entry', 'create'),
        });
        await flushMicrotasks();
        expect(write).toHaveBeenCalledTimes(1);
        if (ending === 'confirmed timeout') {
          finish(socket, 'ui_ack_timeout');
        } else {
          emit(socket, {
            ...loopEvent,
            type: 'finished',
            ok: true,
            reason: 'completed',
            metrics: {
              turns: 0,
              elapsedMs: 1,
              inputTokens: 0,
              outputTokens: 0,
              toolCalls: { requested: 0, admitted: 0 },
            },
            uiSettlement: {
              inputId: first.inputId,
              application: {
                status: 'applied',
                changeId,
                acknowledgment: {
                  id: MessageId('unsent-ack'),
                  actions: [true],
                },
              },
              goals: [],
              continuation: 'safe',
            },
          });
        }
        const status = ending === 'confirmed timeout' ? 'failed' : 'lost';
        expect(await first.result).toMatchObject(
          ending === 'confirmed timeout'
            ? { status, error: { code: 'ui_ack_timeout' } }
            : { status },
        );
        expect(unknown.mock.calls).toEqual(
          ending === 'unconfirmed success'
            ? [[{ type: 'terminal_unconfirmed', runId }]]
            : [],
        );
        gate.resolve();
        await client.commandProcessor.waitForIdle();
        await flushMicrotasks();
        expect(socket.sent).toHaveLength(1);
        expect(client.agent.runs.state.run).toMatchObject({
          inputId: first.inputId,
          status,
          changes: [{ changeId }],
        });
        expect(localChange).toHaveBeenCalledWith(
          expect.objectContaining({
            changeId,
            status: 'applied',
            actionOutcomes: [expect.objectContaining({ ok: true })],
          }),
        );
        expect(write).toHaveBeenCalledTimes(1);
        const next = client.sendMessage('Independent utterance');
        await clock.tickAsync(99);
        expect(socket.sent).toHaveLength(2);
        expect(client.agent.runs.state.run?.status).toBe('pending');
        await clock.tickAsync(1);
        expect(client.agent.runs.state.run?.status).toBe('lost');
        expect(await next.result).toMatchObject({
          inputId: next.inputId,
          status: 'lost',
          changes: [],
        });
      } finally {
        gate.resolve();
        clock.uninstall();
      }
    },
  );

  test.each([
    'confirmed refusal',
    'diagnostic only',
    'truncated refusal',
  ] as const)(
    'a pre-acceptance %s fences dependent admission',
    async (mode) => {
      const clock = FakeTimers.install({
        toFake: ['setTimeout', 'clearTimeout'],
      });
      try {
        const { client, socket } = await setup(100);
        const first = client.enqueueIntent('Unsupported Chart request');
        await flushMicrotasks();
        const request = input(socket, 0);
        if (request.type !== 'chart_request')
          throw new Error('Missing Chart request');
        const next = client.enqueueIntent('Dependent request');
        emit(socket, {
          type: 'error',
          version: AGENT_WIRE_VERSION,
          inputId: request.inputId,
          code: 'opaque_refusal',
          error: 'This session cannot service Chart requests.',
        });
        await clock.tickAsync(99);
        expect(first.store.state.status).toBe('processing');
        let flush: Promise<unknown> | undefined;
        if (mode === 'confirmed refusal') {
          client.scheduleUpdate(pendingMutation);
          flush = client.flushUpdates().catch((error: unknown) => error);
          emit(socket, {
            type: 'refused',
            version: AGENT_WIRE_VERSION,
            inputId: request.inputId,
            code: 'opaque_refusal',
            error: 'This session cannot service Chart requests.',
            continuation: 'fenced',
          });
          await flushMicrotasks();
        } else if (mode === 'truncated refusal') {
          socket.emitJson({
            type: 'engine.agent.event',
            id: MessageId(),
            sessionId,
            event: {
              type: 'refused',
              version: AGENT_WIRE_VERSION,
              inputId: request.inputId,
              code: 'opaque_refusal',
              error: 'This session cannot service Chart requests.',
            },
          });
          await flushMicrotasks();
        } else await clock.tickAsync(1);
        expect(socket.sent).toHaveLength(1);
        const expectedStatus =
          mode === 'confirmed refusal' ? 'failed' : 'unknown';
        expect(first.store.state.status).toBe(expectedStatus);
        if (mode !== 'truncated refusal')
          expect(await first.result).toMatchObject({
            status: expectedStatus,
            error: {
              code: 'opaque_refusal',
              message: 'This session cannot service Chart requests.',
            },
          });
        await flushMicrotasks();
        expect(socket.sent).toHaveLength(1);
        expect(next.store.state.status).toBe('unknown');
        expect(await next.result).not.toHaveProperty('agentOutcome');
        if (mode === 'confirmed refusal')
          expect(await first.result).toMatchObject({
            agentOutcome: {
              type: 'refused',
              inputId: request.inputId,
              continuation: 'fenced',
            },
          });
        else expect(await first.result).not.toHaveProperty('agentOutcome');
        if (flush) {
          const failure = await flush;
          expect(failure).toMatchObject({ code: 'opaque_refusal' });
          expect(failure).not.toHaveProperty('agentOutcome');
        }
      } finally {
        clock.uninstall();
      }
    },
  );
  test.each(['text', 'voice'] as const)(
    'a native %s utterance acknowledges the observed tiling Chart after switching to grid',
    async (source) => {
      const { client, socket } = await setup(30_000, vesselWithTransition(), {
        utterance: true,
      });
      const dimensions = client.chartManager.getDimensions();
      const ticket =
        source === 'text'
          ? client.sendMessage('show entry')
          : client.sendMessage('show entry', { source });
      const utterance = acceptUtterance(socket);
      expect(utterance).toMatchObject({
        inputId: ticket.inputId,
        source,
        chart: {
          context: { layoutMode: 'tiling', chartDimensions: dimensions },
          instances: [],
          layout: { type: 'tiling', tree: [], instances: [] },
        },
      });
      const response = createMockResponse(ticket.inputId, 'entry', 'create');
      const hidden = createMockResponse(ticket.inputId, 'hidden', 'create');
      if (response.layout.type !== 'tiling' || hidden.layout.type !== 'tiling')
        throw new Error('Expected tiling');
      const layout = {
        ...response.layout,
        tree: [tilingLeafToken(InstanceId('entry'))],
        instances: [...response.layout.instances, ...hidden.layout.instances],
      };
      const write = mock(() => {
        expect(client.commandProcessor.store.state.layout).toEqual(layout);
        return ok(undefined);
      });
      client.commandProcessor.registerRunner(InstanceId('entry'), {
        create: write,
      });
      client.setLayoutMode('grid');
      client.chartManager.setDimensions(resizedDimensions);
      client.scheduleUpdate(pendingMutation);
      emit(socket, {
        type: 'ui_change',
        version: AGENT_WIRE_VERSION,
        runId,
        changeId,
        response: { ...response, layout },
      });
      await flushMicrotasks();
      expect(write).toHaveBeenCalledTimes(1);
      const instances = [
        { instanceId: 'entry', vesselId: 'vessel-1', variant: 'written' },
        { instanceId: 'hidden', vesselId: 'vessel-1', variant: 'default' },
      ];
      expect(input(socket, 1)).toMatchObject({
        type: 'ui_applied',
        changeId,
        status: 'applied',
        actionOutcomes: [{ ok: true }],
        chart: {
          context: {
            layoutMode: 'tiling',
            chartDimensions: resizedDimensions,
            updateReasons: [],
          },
          layout: { ...layout, instances },
          instances,
          vessels: [{ id: 'vessel-1', variants: { written: {} } }],
        },
      });
      finish(socket);
      expect((await ticket.result).status).toBe('finished');
      const next = client.sendMessage('plan again');
      expect(input(socket, 2)).toMatchObject({
        type: 'utterance',
        inputId: next.inputId,
        chart: {
          context: { layoutMode: 'grid', updateReasons: [] },
          layout: { type: 'grid', positions: [] },
          instances,
        },
      });
      expect(socket.sent).toHaveLength(3);
      const planning = client.processIntent('plan pending Chart updates');
      void planning.catch(() => {});
      await flushMicrotasks();
      expect(decodeClientEnvelope(socket.sent[3])).toMatchObject({
        ok: true,
        value: {
          type: 'chart_request',
          request: {
            context: {
              layoutMode: 'grid',
              updateReasons: expect.arrayContaining([
                {
                  type: 'chart_resize',
                  previous: dimensions,
                  current: resizedDimensions,
                },
                pendingMutation,
                { type: 'user_intent', intent: 'plan pending Chart updates' },
              ]),
            },
          },
        },
      });
      await client.dispose();
      await planning.catch(() => {});
    },
  );

  test.each([false, true])(
    'a native utterance acknowledges a pre-enqueue refusal with the observed Chart (diagnostics: %s)',
    async (diagnostics) => {
      let snapshot = 'at refusal';
      const original = createMockResponseVessel('create');
      const vessel: VesselDefinition = {
        ...original,
        variants: {
          default: {
            ...original.variants.default,
            props: { snapshot: { toJSON: () => snapshot } },
          },
        },
      };
      const { client, socket } = await setup(30_000, vessel, {
        utterance: true,
      });
      if (diagnostics) client.diagnostics.subscribeMetadata(() => {});
      const entry = InstanceId('entry');
      const seed = createMockResponse(MessageId(), entry, 'create').layout;
      if (seed.type !== 'tiling') throw new Error('Expected tiling');
      const previous = { ...seed, tree: [tilingLeafToken(entry)] };
      client.commandProcessor.setLayout(previous);
      await client.commandProcessor.waitForIdle();
      const write = mock(() => ok(undefined));
      client.commandProcessor.registerRunner(entry, { create: write });
      const observed = mock(() => {});
      client.agent.events.on('ui_change', observed);
      const ticket = client.sendMessage('write entry');
      acceptUtterance(socket);
      client.setLayoutMode('grid');
      client.commandProcessor.dispose();
      const dispatch = spyOn(client.commandProcessor, 'dispatchSettled');
      try {
        emit(socket, {
          type: 'ui_change',
          version: AGENT_WIRE_VERSION,
          runId,
          changeId,
          response: {
            ...createMockResponse(ticket.inputId, entry, 'create'),
            layout: { ...seed, tree: [] },
          },
        });
        snapshot = 'later';
        await flushMicrotasks();
        expect(dispatch).not.toHaveBeenCalled();
        expect(write).not.toHaveBeenCalled();
        expect(client.commandProcessor.store.state.layout).toEqual(previous);
        expect(observed).toHaveBeenCalledTimes(1);
        expect(observed).toHaveBeenCalledWith({
          type: 'ui_change',
          runId,
          changeId,
          status: 'unknown',
          actionOutcomes: [{ ok: false, error: 'no result recorded' }],
        });
        expect(socket.sent).toHaveLength(2);
        expect(input(socket, 1)).toMatchObject({
          type: 'ui_applied',
          changeId,
          status: 'unknown',
          actionOutcomes: [],
          chart: {
            context: { layoutMode: 'tiling', updateReasons: [] },
            layout: previous,
            instances: previous.instances,
            vessels: [
              { variants: { default: { props: { snapshot: 'at refusal' } } } },
            ],
          },
        });
        finish(socket, 'ui_apply_unknown');
        expect((await ticket.result).status).toBe('failed');
        expect(socket.sent).toHaveLength(2);
      } finally {
        dispatch.mockRestore();
      }
    },
  );

  test('a native utterance keeps a successful Action record when its batch Chart cannot be serialized', async () => {
    const clock = FakeTimers.install();
    try {
      let writes = 0;
      let failedCaptures = 0;
      const original = createMockResponseVessel('create');
      const vessel: VesselDefinition = {
        ...original,
        variants: {
          default: {
            ...original.variants.default,
            props: {
              value: {
                toJSON() {
                  if (writes === 0) return 'initial';
                  if (failedCaptures++ === 0)
                    throw new Error('batch capture unavailable');
                  return 'serializable again';
                },
              },
            },
          },
        },
      };
      const { client, socket } = await setup(30_000, vessel, {
        utterance: true,
        agentRunStaleTimeoutMs: 100,
      });
      const observed = mock(() => {});
      client.agent.events.on('ui_change', observed);
      const diagnostics: string[] = [];
      client.diagnostics.subscribeMetadata((kind) => diagnostics.push(kind));
      const later: TilingLayout = { type: 'tiling', tree: [], instances: [] };
      client.commandProcessor.registerRunner(InstanceId('entry'), {
        create: () => {
          writes++;
          client.commandProcessor.setLayout(later);
          return ok(undefined);
        },
      });
      const ticket = client.sendMessage('write entry');
      const utterance = acceptUtterance(socket);
      expect(
        utterance.chart.vessels[0].variants[VariantName('default')].props.value,
      ).toBe('initial');
      client.setLayoutMode('grid');
      emit(socket, {
        type: 'ui_change',
        version: AGENT_WIRE_VERSION,
        runId,
        changeId,
        response: createMockResponse(ticket.inputId, 'entry', 'create'),
      });
      await client.commandProcessor.waitForIdle();
      await flushMicrotasks();
      expect(writes).toBe(1);
      expect(failedCaptures).toBe(1);
      const { layout, instances } = client.commandProcessor.store.state;
      expect(layout).toEqual(later);
      const laterChart = ChartRequestSchema.parse(
        JSON.parse(
          JSON.stringify({
            ...utterance.chart,
            layout,
            instances: [...instances.values()],
            vessels: client.vesselManager.getAll(),
          }),
        ),
      );
      expect(laterChart).toMatchObject({
        layout: later,
        instances: [],
        vessels: [
          { variants: { default: { props: { value: 'serializable again' } } } },
        ],
      });
      expect(observed).toHaveBeenCalledTimes(1);
      expect(observed).toHaveBeenCalledWith({
        type: 'ui_change',
        runId,
        changeId,
        status: 'unknown',
        actionOutcomes: [{ ok: true }],
      });
      expect(socket.sent).toHaveLength(1);
      expect(diagnostics).toContain('client.agent.input.sent');
      expect(diagnostics).not.toContain('client.agent.ui.applied');
      await clock.tickAsync(100);
      expect(await ticket.result).toMatchObject({
        status: 'lost',
        lostReason: 'stale_run',
      });
      finish(socket, 'ui_ack_timeout');
      await clock.tickAsync(100);
      expect(socket.sent).toHaveLength(1);
      expect(writes).toBe(1);
      expect(observed).toHaveBeenCalledTimes(1);
      const fresh = client.sendMessage('show the later Chart');
      expect(fresh.inputId).not.toBe(ticket.inputId);
      expect(input(socket, 1)).toMatchObject({
        type: 'utterance',
        inputId: fresh.inputId,
        chart: {
          ...laterChart,
          context: { ...laterChart.context, layoutMode: 'grid' },
          layout: { type: 'grid', positions: [] },
        },
      });
    } finally {
      clock.uninstall();
    }
  });

  test.each(
    [true, false].flatMap((utterance) =>
      (['empty', 'refused', 'partial'] as const).map((scenario) => ({
        utterance,
        route: utterance ? 'utterance' : 'dispatch',
        scenario,
      })),
    ),
  )(
    '$route acknowledgment describes its own $scenario batch',
    async ({ utterance, scenario }) => {
      const { client, socket } = await setup(
        30_000,
        createMockResponseVessel('create', 'second'),
        { utterance },
      );
      const entry = InstanceId('entry');
      const seed = createMockResponse(MessageId(), entry, 'create').layout;
      if (seed.type !== 'tiling') throw new Error('Expected tiling');
      const previous = { ...seed, tree: [tilingLeafToken(entry)] };
      const empty: TilingLayout = { type: 'tiling', tree: [], instances: [] };
      if (scenario === 'refused') {
        client.commandProcessor.setLayout(previous);
        await client.commandProcessor.waitForIdle();
      } else {
        expect(client.commandProcessor.store.state.layout).toBeNull();
      }
      const ticket = utterance
        ? client.sendMessage(scenario)
        : client.enqueueIntent(scenario);
      await flushMicrotasks();
      const request = utterance ? acceptUtterance(socket) : accept(socket);
      if (scenario !== 'refused') {
        const chart =
          request.type === 'utterance' ? request.chart : request.request;
        expect(chart).toMatchObject({
          context: { layoutMode: 'tiling' },
          layout: empty,
          instances: [],
        });
      }

      const order: string[] = [];
      client.commandProcessor.registerRunner(entry, {
        create: () => {
          expect(client.commandProcessor.store.state.layout).toEqual(previous);
          order.push('first');
          client.commandProcessor.setLayout(empty);
          return ok(undefined);
        },
        second: () => {
          expect(client.commandProcessor.store.state.layout).toEqual(previous);
          order.push('second');
          return err(new Error('Second write uncertain'));
        },
      });
      const changes: unknown[] = [];
      client.agent.events.on('ui_change', (event) => changes.push(event));
      const response =
        scenario === 'empty'
          ? createMockEmptyResponse(request.inputId)
          : createMockResponse(request.inputId, entry, 'create');
      const [action] = response.executionPlan;
      const status = (
        {
          empty: 'applied',
          refused: 'failed',
          partial: 'unknown',
        } as const
      )[scenario];
      client.setLayoutMode('grid');
      emit(socket, {
        type: 'ui_change',
        version: AGENT_WIRE_VERSION,
        runId,
        changeId,
        response: {
          ...response,
          layout:
            scenario === 'refused'
              ? {
                  ...previous,
                  tree: ['V', tilingLeafToken(entry), tilingLeafToken(entry)],
                }
              : scenario === 'partial'
                ? previous
                : response.layout,
          executionPlan:
            scenario === 'partial'
              ? [action, { ...action, action: ActionName('second') }]
              : response.executionPlan,
        },
      });
      await flushMicrotasks();
      const observedLayout = scenario === 'empty' ? empty : previous;
      expect(input(socket, 1)).toMatchObject({
        type: 'ui_applied',
        changeId,
        status,
        chart: {
          context: { layoutMode: 'tiling', updateReasons: [] },
          layout: observedLayout,
          instances: observedLayout.instances,
        },
        actionOutcomes:
          scenario === 'partial' ? [{ ok: true }, { ok: false }] : [],
      });
      expect(socket.sent).toHaveLength(2);
      expect(order).toEqual(scenario === 'partial' ? ['first', 'second'] : []);
      if (scenario === 'partial')
        expect(client.commandProcessor.store.state.layout).toEqual(empty);
      if (utterance) {
        expect(changes).toHaveLength(1);
        expect(changes[0]).toMatchObject({ runId, changeId, status });
        if (scenario === 'refused')
          expect(changes[0]).toMatchObject({
            actionOutcomes: [
              { ok: false, error: expect.stringContaining('not run') },
            ],
          });
      }
      finish(socket, scenario === 'empty' ? undefined : `ui_apply_${status}`);
      expect((await ticket.result).status).toBe(
        utterance ? (scenario === 'empty' ? 'finished' : 'failed') : status,
      );
    },
  );

  test('captures accepted opaque Vessel values with wire semantics at Action completion', async () => {
    let phase = 'before-write';
    const value = { toJSON: () => ({ phase }) };
    const date = new Date('2026-01-02T00:00:00Z');
    const callback = () => {};
    const original = createMockResponseVessel('create');
    const vessel: VesselDefinition = {
      ...original,
      variants: {
        default: {
          ...original.variants.default,
          props: { value, callback, date },
          actions: [
            {
              ...original.variants.default.actions[0],
              parameters: [
                {
                  name: 'value',
                  type: 'object',
                  description: 'Opaque value',
                  defaultValue: value,
                  enum: [value, callback, date],
                },
                {
                  name: 'callback',
                  type: 'object',
                  description: 'Optional callback',
                  defaultValue: callback,
                },
              ],
            },
          ],
        },
      },
    };
    const { client, socket } = await setup(30_000, vessel);
    const write = mock(() => {
      phase = 'after-write';
      return ok(undefined);
    });
    client.commandProcessor.registerRunner(InstanceId('entry'), {
      create: write,
    });
    client.commandProcessor.events.on('command_complete', ({ command }) => {
      if (command.kind === 'execute_actions')
        queueMicrotask(() => {
          phase = 'later';
        });
    });
    const ticket = client.enqueueIntent('write with opaque metadata');
    await flushMicrotasks();
    const request = accept(socket);
    expect(
      request.request.vessels[0].variants[VariantName('default')].props.value,
    ).toEqual({
      phase: 'before-write',
    });
    emit(socket, {
      type: 'ui_change',
      version: AGENT_WIRE_VERSION,
      runId,
      changeId,
      response: createMockResponse(request.inputId, 'entry', 'create'),
    });
    await flushMicrotasks();
    expect(write).toHaveBeenCalledTimes(1);
    expect(phase).toBe('later');
    expect(socket.sent).toHaveLength(2);
    const acknowledgment = input(socket, 1);
    if (acknowledgment.type !== 'ui_applied')
      throw new Error('Missing acknowledgment');
    const variant =
      acknowledgment.chart.vessels[0].variants[VariantName('default')];
    expect(variant.props).toEqual({
      value: { phase: 'after-write' },
      date: date.toISOString(),
    });
    expect(variant.actions[0].parameters).toEqual([
      {
        name: 'value',
        type: 'object',
        description: 'Opaque value',
        defaultValue: { phase: 'after-write' },
        enum: [{ phase: 'after-write' }, null, date.toISOString()],
      },
      { name: 'callback', type: 'object', description: 'Optional callback' },
    ]);
    finish(socket);
    expect((await ticket.result).status).toBe('applied');
    expect(write).toHaveBeenCalledTimes(1);
  });

  test('a genuine capture failure stays unknown and stops admission after the write', async () => {
    let written = false;
    const original = createMockResponseVessel('create');
    const vessel: VesselDefinition = {
      ...original,
      variants: {
        default: {
          ...original.variants.default,
          props: {
            value: {
              toJSON() {
                if (written) throw new Error('capture unavailable');
                return 'ready';
              },
            },
          },
        },
      },
    };
    const { client, connector, socket } = await setup(30_000, vessel);
    const write = mock(() => {
      written = true;
      return ok(undefined);
    });
    client.commandProcessor.registerRunner(InstanceId('entry'), {
      create: write,
    });
    const ticket = client.enqueueIntent('write before capture fails');
    await flushMicrotasks();
    const request = accept(socket);
    emit(socket, {
      type: 'ui_change',
      version: AGENT_WIRE_VERSION,
      runId,
      changeId,
      response: createMockResponse(request.inputId, 'entry', 'create'),
    });
    const result = await ticket.result;
    expect(result).toMatchObject({
      status: 'unknown',
      error: { message: 'capture unavailable' },
    });
    await expect(client.processIntent('retry')).rejects.toThrow();
    await expect(
      connector.process({ ...buildEnvelope(MessageId()), sessionId }),
    ).rejects.toThrow(/settlement requires a full Chart/);
    expect(socket.sent).toHaveLength(1);
    expect(write).toHaveBeenCalledTimes(1);
  });

  test('cross-session history errors reject promptly without stopping the active agent request', async () => {
    const { client, connector, socket } = await setup();
    const ticket = client.enqueueIntent('show entry');
    await flushMicrotasks();
    const request = accept(socket);
    const history = connector.getHistory(SessionId('other-session'));
    const historyRequest = decodeClientEnvelope(socket.sent[1]);
    if (isErr(historyRequest)) throw historyRequest.error;
    let failure: unknown;
    void history.catch((error: unknown) => {
      failure = error;
    });
    socket.emitJson(
      EngineErrorMessage({
        sessionId: SessionId('other-session'),
        requestId: historyRequest.value.id,
        error: 'history backend down',
        code: 'HistoryError',
      }),
    );
    await flushMicrotasks();
    expect(failure).toMatchObject({
      message: 'history backend down',
      code: 'HistoryError',
    });
    socket.emitJson(
      EngineErrorMessage({
        sessionId: SessionId('other-session'),
        requestId: request.inputId,
        error: 'unrelated session error',
      }),
    );
    emit(socket, {
      type: 'ui_change',
      version: AGENT_WIRE_VERSION,
      runId,
      changeId,
      response: {
        ...createMockResponse(request.inputId, 'entry', 'create'),
        executionPlan: [],
      },
    });
    await flushMicrotasks();
    finish(socket);
    expect((await ticket.result).status).toBe('applied');
  });

  test.each(['text', 'voice'] as const)(
    '%s conversation input cannot compete with client-dispatched native requests',
    async (source) => {
      const { client, socket } = await setup();
      await expect(
        client.sendMessage('write through conversation', { source }).result,
      ).resolves.toMatchObject({ status: 'not_submitted' });
      expect(socket.sent).toHaveLength(0);
      const write = mock(() => ok(undefined));
      client.commandProcessor.registerRunner(InstanceId('entry'), {
        create: write,
      });
      const ticket = client.enqueueIntent('write through dispatch');
      await flushMicrotasks();
      const request = accept(socket);
      await expect(
        client.sendMessage('competing write', { source }).result,
      ).resolves.toMatchObject({ status: 'not_submitted' });
      expect(socket.sent).toHaveLength(1);
      emit(socket, {
        type: 'ui_change',
        version: AGENT_WIRE_VERSION,
        runId,
        changeId,
        response: createMockResponse(request.inputId, 'entry', 'create'),
      });
      await flushMicrotasks();
      finish(socket);
      expect((await ticket.result).status).toBe('applied');
      expect(write).toHaveBeenCalledTimes(1);
      expect(socket.sent).toHaveLength(2);
    },
  );

  test('legacy subclass settlement methods remain callable', async () => {
    let acknowledged = false;
    class CustomConnector extends WebSocketConnector {
      override async applicationSettled() {
        acknowledged = true;
      }
    }
    const connector = new CustomConnector({ url: 'ws://test' });
    await connector.applicationSettled();
    expect(acknowledged).toBe(true);
    expect(
      new WebSocketConnector({ url: 'ws://test' }).applicationSettled,
    ).toBeUndefined();
  });

  test.each(['before acceptance', 'during the accepted run'] as const)(
    'a safely refused ID is rejected locally and its delayed refusal is ignored %s',
    async (when) => {
      const { client, connector, socket } = await setup();
      const first = client.enqueueIntent('show the order');
      await flushMicrotasks();
      const request = input(socket, 0);
      if (request.type !== 'chart_request') throw new Error('Missing request');
      emit(socket, {
        type: 'error',
        version: AGENT_WIRE_VERSION,
        inputId: request.inputId,
        code: 'connection_busy',
        error: 'Wait for pending work.',
      });
      await flushMicrotasks();
      expect(first.store.state.status).toBe('processing');
      expect(socket.sent).toHaveLength(1);
      const refusal = {
        type: 'refused',
        version: AGENT_WIRE_VERSION,
        inputId: request.inputId,
        code: 'connection_busy',
        error: 'Wait for pending work.',
        continuation: 'safe',
      } as const;
      emit(socket, refusal);
      const refused = await first.result;
      expect(refused).toMatchObject({
        status: 'failed',
        error: { code: 'connection_busy' },
        agentOutcome: {
          type: 'refused',
          inputId: request.inputId,
          continuation: 'safe',
        },
      });
      if (refused.status !== 'failed') throw new Error('Expected refusal');
      expect(refused.error).toHaveProperty(
        'agentOutcome',
        refused.agentOutcome,
      );
      await flushMicrotasks();
      expect(socket.sent).toHaveLength(1);

      client.chartManager.setDimensions({ columns: 17, rows: 9 });
      const repeated = connector.process({
        ...buildEnvelope(request.inputId),
        sessionId,
        request: {
          ...request.request,
          context: {
            ...request.request.context,
            chartDimensions: { columns: 17, rows: 9 },
          },
        },
      });
      void repeated.catch(() => {});
      await flushMicrotasks();
      expect(socket.sent).toHaveLength(1);
      await expect(repeated).rejects.toThrow(
        /input ID has already been retired/,
      );

      const second = client.enqueueIntent('show the receipt');
      await flushMicrotasks();
      expect(socket.sent).toHaveLength(2);
      if (when === 'before acceptance') emit(socket, refusal);
      const next = accept(socket, 1);
      if (when === 'during the accepted run') emit(socket, refusal);
      expect(next.inputId).not.toBe(request.inputId);
      expect(next.request.context.chartDimensions).toEqual({
        columns: 17,
        rows: 9,
      });
      emit(socket, {
        type: 'ui_change',
        version: AGENT_WIRE_VERSION,
        runId,
        changeId,
        response: {
          ...createMockResponse(next.inputId, 'entry', 'create'),
          executionPlan: [],
        },
      });
      await flushMicrotasks();
      finish(socket);
      expect((await second.result).status).toBe('applied');
      expect(socket.sent).toHaveLength(3);
    },
  );

  test.each(['schema', 'encoding'] as const)(
    '%s refusal sends nothing and only a new explicit intent can dispatch after repair',
    async (boundary) => {
      const encodingError = new Error('Fixture serialization unavailable');
      let failEncoding = boundary === 'encoding';
      const original = createMockResponseVessel('create');
      const vessel = {
        ...original,
        variants: {
          default: {
            ...original.variants.default,
            props: {
              value: {
                toJSON() {
                  if (failEncoding) throw encodingError;
                  return 'ready';
                },
              },
            },
          },
        },
      };
      const { client, connector, socket } = await setup(100, vessel);
      if (boundary === 'encoding') {
        const forward = connector.process.bind(connector);
        spyOn(connector, 'process').mockImplementation((request) =>
          forward({ ...request }),
        );
      }
      const clock = FakeTimers.install({
        toFake: ['setTimeout', 'clearTimeout'],
      });
      try {
        const timersBefore = clock.countTimers();
        const previous =
          boundary === 'schema'
            ? { columns: 16, rows: 9 }
            : client.chartManager.getDimensions();
        if (boundary === 'schema') {
          client.chartManager.setDimensions(previous);
          client.chartManager.setDimensions(
            Object.freeze({ columns: 0, rows: 9 }),
          );
          expect(client.chartManager.getDimensions()).toEqual({
            columns: 0,
            rows: 9,
          });
        } else client.chartManager.setDimensions({ ...resizedDimensions });
        client.scheduleUpdate(pendingMutation);
        // An explicit intent can claim the updates before the timer's queued wake runs.
        if (boundary === 'encoding') clock.tick(300);
        const refusal = client.processIntent('refused intent');
        failEncoding = false;
        if (boundary === 'schema')
          await expect(refusal).rejects.toThrow(/chartDimensions/);
        else await expect(refusal).rejects.toBe(encodingError);
        expect(socket.sent).toEqual([]);
        expect(clock.countTimers()).toBe(timersBefore);
        await clock.tickAsync(1000);
        expect(socket.sent).toEqual([]);

        if (boundary === 'schema')
          client.chartManager.setDimensions({ ...resizedDimensions });
        const newerMutation = {
          ...pendingMutation,
          changes: 'Entry changed again',
        };
        client.scheduleUpdate(newerMutation);
        await flushMicrotasks();
        expect(socket.sent).toEqual([]);

        const send = socket.send.bind(socket);
        socket.send = (data) => {
          send(data);
          if (socket.sent.length === 1) {
            const request = accept(socket);
            emit(socket, {
              type: 'ui_change',
              version: AGENT_WIRE_VERSION,
              runId,
              changeId,
              response: createMockEmptyResponse(request.inputId),
            });
          } else finish(socket);
        };
        const next = client.enqueueIntent('new explicit intent');
        expect((await next.result).status).toBe('applied');
        expect(socket.sent).toHaveLength(2);
        const request = input(socket, 0);
        if (request.type !== 'chart_request')
          throw new Error('Missing repaired request');
        expect(request.request.context).toMatchObject({
          chartDimensions: resizedDimensions,
          updateReasons: [
            { type: 'chart_resize', previous, current: resizedDimensions },
            {
              ...newerMutation,
              changes: 'Entry changed externally, Entry changed again',
            },
            { type: 'user_intent', intent: 'new explicit intent' },
          ],
        });
        expect(input(socket, 1)).toMatchObject({
          type: 'ui_applied',
          changeId,
          chart: {
            context: {
              chartDimensions: resizedDimensions,
              updateReasons: [],
            },
          },
        });
        await clock.tickAsync(1000);
        expect(socket.sent).toHaveLength(2);
      } finally {
        clock.uninstall();
      }
    },
  );

  test('unstringifiable local preparation failure clears the native slot before the deadline', async () => {
    const { connector, socket } = await setup();
    const clock = FakeTimers.install({
      toFake: ['setTimeout', 'clearTimeout'],
    });
    try {
      const before = clock.countTimers();
      const request = { ...buildEnvelope(MessageId()), sessionId };
      let broken = true;
      const context = Object.defineProperty(
        request.request.context,
        'layoutMode',
        {
          get() {
            if (broken) throw Object.create(null);
            return 'grid';
          },
        },
      );
      const result = await connector
        .process({ ...request, request: { ...request.request, context } })
        .catch((error: unknown) => error);
      expect(result).toBeInstanceOf(Error);
      expect(socket.sent).toHaveLength(0);
      expect(clock.countTimers()).toBe(before);
      broken = false;
      const next = connector.process({ ...request, id: MessageId() });
      void next.catch(() => {});
      expect(socket.sent).toHaveLength(1);
      const sent = accept(socket);
      const response = createMockEmptyResponse(sent.inputId);
      emit(socket, {
        type: 'ui_change',
        version: AGENT_WIRE_VERSION,
        runId,
        changeId,
        response,
      });
      expect(await next).toMatchObject(response);
      expect(input(socket, 0)).toMatchObject({ inputId: sent.inputId });
      await connector.disconnect();
      expect(clock.countTimers()).toBe(before);
    } finally {
      clock.uninstall();
    }
  });

  test('a native preparation error proves only one refusal of its exact logical request', async () => {
    const { connector, socket } = await setup();
    const original = { ...buildEnvelope(MessageId()), sessionId };
    const error = new Error('reused preparation error');
    const context = Object.defineProperty(
      original.request.context,
      'layoutMode',
      {
        get() {
          throw error;
        },
      },
    );
    await expect(
      connector.process({
        ...original,
        request: { ...original.request, context },
      }),
    ).rejects.toBe(error);
    expect(
      consumeChartRequestPreparationFailure(
        {
          ...original,
          sessionId: SessionId('other-session'),
        },
        error,
      ),
    ).toBe(false);
    expect(
      consumeChartRequestPreparationFailure(
        {
          ...original,
          id: MessageId(),
        },
        error,
      ),
    ).toBe(false);
    expect(
      consumeChartRequestPreparationFailure(
        { ...original },
        new Error(error.message),
      ),
    ).toBe(false);
    expect(consumeChartRequestPreparationFailure({ ...original }, error)).toBe(
      true,
    );
    expect(consumeChartRequestPreparationFailure({ ...original }, error)).toBe(
      false,
    );
    expect(socket.sent).toHaveLength(0);
  });

  test('abort during acknowledgment construction sends no ui_applied frame', async () => {
    const { client, connector, socket } = await setup();
    const request = { ...buildEnvelope(MessageId()), sessionId };
    const response = connector.process(request);
    accept(socket);
    emit(socket, {
      type: 'ui_change',
      version: AGENT_WIRE_VERSION,
      runId,
      changeId,
      response: createMockEmptyResponse(request.id),
    });
    await response;
    const cancellation = new AbortController();
    const base = createMockResponseVessel('create');
    const vessel: VesselDefinition = {
      ...base,
      variants: {
        default: {
          ...base.variants.default,
          props: {
            reentrant: {
              toJSON() {
                cancellation.abort();
                return 'ready';
              },
            },
          },
        },
      },
    };
    await expect(
      connector.applicationSettled?.(
        {
          requestId: request.id,
          result: { status: 'applied' },
          actions: [],
          chart: client.getStructuralSnapshot(),
          chartRequest: ChartRequestSchema.parse({
            ...request.request,
            vessels: [vessel],
          }),
        },
        cancellation.signal,
      ),
    ).rejects.toThrow(/acknowledgment cancelled/);
    expect(cancellation.signal.aborted).toBe(true);
    expect(socket.sent).toHaveLength(1);
  });

  test('an expired ticket discards its delivered response before releasing native admission', async () => {
    const clock = FakeTimers.install({
      toFake: ['setTimeout', 'clearTimeout'],
    });
    try {
      const { client, connector, socket } = await setup(
        10_000,
        createMockResponseVessel('create'),
        { intentQueue: { activeTimeoutMs: 25 } },
      );
      const write = mock(() => ok(undefined));
      client.commandProcessor.registerRunner(InstanceId('entry'), {
        create: write,
      });
      const ticket = client.enqueueIntent('retired write');
      await flushMicrotasks();
      const request = accept(socket);
      client.requestCoordinator.events.on('processing_completed', () =>
        clock.tick(25),
      );
      emit(socket, {
        type: 'ui_change',
        version: AGENT_WIRE_VERSION,
        runId,
        changeId,
        response: createMockResponse(request.inputId, 'entry', 'create'),
      });
      expect((await ticket.result).status).toBe('unknown');
      await flushMicrotasks();
      expect(client.intentScheduler.store.state.phase).toBe('idle');
      await expect(
        connector.process({ ...buildEnvelope(MessageId()), sessionId }),
      ).rejects.toThrow(/discarded/);
      expect(socket.sent).toHaveLength(1);
      expect(write).not.toHaveBeenCalled();
    } finally {
      clock.uninstall();
    }
  });

  test('completed IDs are rejected without a send until a fresh socket opens', async () => {
    const { client, connector, socket } = await setup();
    const request = { ...buildEnvelope(MessageId()), sessionId };
    const round = async (
      remote: FakeWebSocket,
      message = request,
      run = runId,
      changeKey = changeId,
    ) => {
      const index = remote.sent.length;
      const response = connector.process(message);
      const observed = mock();
      void response.then(observed, () => {});
      accept(remote, index, run);
      const change: AgentUiChangeEvent = {
        type: 'ui_change',
        version: AGENT_WIRE_VERSION,
        runId: run,
        changeId: changeKey,
        response: createMockEmptyResponse(message.id),
      };
      emit(remote, change);
      emit(remote, change);
      await flushMicrotasks();
      expect(observed).toHaveBeenCalledTimes(1);
      const settled = connector.applicationSettled?.({
        requestId: message.id,
        result: { status: 'applied' },
        actions: [],
        chart: client.getStructuralSnapshot(),
        chartRequest: message.request,
      });
      finish(remote, undefined, run);
      await settled;
      emit(remote, change);
      expect(remote.sent).toHaveLength(index + 2);
    };
    await round(socket);
    const repeated = connector.process(structuredClone(request));
    void repeated.catch(() => {});
    await flushMicrotasks();
    expect(socket.sent).toHaveLength(2);
    await expect(repeated).rejects.toThrow(/input ID has already been retired/);
    await round(
      socket,
      { ...buildEnvelope(MessageId('fresh-input')), sessionId },
      RunId('fresh-run'),
      ChangeId('fresh-change'),
    );
    await connector.disconnect();
    const fresh = await connectAndOpen(connector, sessionId);
    expect(fresh).not.toBe(socket);
    await round(fresh);
  });

  test.each([
    { name: 'empty', ids: [], applied: true, callerEdits: false },
    {
      name: 'ordered partial',
      ids: ['one', 'three'],
      applied: true,
      callerEdits: false,
    },
    {
      name: 'foreign',
      ids: ['one', 'foreign'],
      applied: false,
      callerEdits: false,
    },
    {
      name: 'duplicate',
      ids: ['one', 'one'],
      applied: false,
      callerEdits: false,
    },
    {
      name: 'reordered',
      ids: ['three', 'one'],
      applied: false,
      callerEdits: false,
    },
    {
      name: 'original ID after caller edits it',
      ids: ['one'],
      applied: true,
      callerEdits: true,
    },
    {
      name: 'substituted ID after caller edits it',
      ids: ['substituted'],
      applied: false,
      callerEdits: true,
    },
  ])(
    'native verdict correlation accepts only an ordered subset: $name',
    async ({ ids, applied, callerEdits }) => {
      const { client, connector, socket } = await setup();
      const original = { ...buildEnvelope(MessageId()), sessionId };
      const reasons = ['one', 'two', 'three'].map((id) => ({
        type: 'user_intent' as const,
        id,
        intent: id,
      }));
      const request: ChartRequestMessage = {
        ...original,
        request: {
          ...original.request,
          context: {
            ...original.request.context,
            updateReasons: reasons,
          },
        },
      };
      const response = connector.process(request);
      const outbound = accept(socket);
      if (callerEdits) {
        expect(outbound.request.context.updateReasons[0]).toMatchObject({
          id: 'one',
        });
        reasons[0].id = 'substituted';
      }
      emit(socket, {
        type: 'ui_change',
        version: AGENT_WIRE_VERSION,
        runId,
        changeId,
        response: createMockEmptyResponse(request.id),
      });
      await response;
      const settled = connector.applicationSettled?.({
        requestId: request.id,
        result: { status: 'applied' },
        actions: [],
        chart: client.getStructuralSnapshot(),
        chartRequest: request.request,
      });
      finish(
        socket,
        undefined,
        runId,
        false,
        ids.map((id) => ({
          verdict: { id, status: 'planned' },
          status: 'applied',
        })),
      );
      if (applied) await expect(settled).resolves.toBeUndefined();
      else
        await expect(settled).rejects.toThrow(
          /Unexpected native agent finished/,
        );
      expect(socket.sent).toHaveLength(2);
    },
  );

  test('does not acknowledge the first native write with an unmeasured default grid', async () => {
    const { client, socket } = await setup();
    const zero = { columns: 0, rows: 0 };
    const write = mock(() => {
      client.chartManager.setDimensions(zero);
      return ok(undefined);
    });
    client.commandProcessor.registerRunner(InstanceId('entry'), {
      create: write,
    });
    const ticket = client.enqueueIntent(
      'write before first usable measurement',
    );
    await flushMicrotasks();
    const request = accept(socket);
    emit(socket, {
      type: 'ui_change',
      version: AGENT_WIRE_VERSION,
      runId,
      changeId,
      response: createMockResponse(request.inputId, 'entry', 'create'),
    });
    await flushMicrotasks();
    expect(client.chartManager.getDimensions()).toEqual(zero);
    expect(write).toHaveBeenCalledTimes(1);
    expect(socket.sent).toHaveLength(1);
    expect((await ticket.result).status).toBe('unknown');
    client.chartManager.setDimensions({ columns: 12, rows: 8 });
    await expect(
      client.processIntent('try after measurement'),
    ).rejects.toThrow();
    expect(socket.sent).toHaveLength(1);
    expect(write).toHaveBeenCalledTimes(1);
  });

  test('settles a native write with last usable dimensions while keeping current Chart evidence', async () => {
    const { client, socket } = await setup();
    const usable = { columns: 12, rows: 8 };
    client.chartManager.setDimensions(usable);
    const zero = { columns: 0, rows: usable.rows };
    const write = mock(() => {
      client.chartManager.setDimensions(zero);
      return ok(undefined);
    });
    client.commandProcessor.registerRunner(InstanceId('entry'), {
      create: write,
    });
    const ticket = client.enqueueIntent('write before Chart collapses');
    await flushMicrotasks();
    const request = accept(socket);
    emit(socket, {
      type: 'ui_change',
      version: AGENT_WIRE_VERSION,
      runId,
      changeId,
      response: createMockResponse(request.inputId, 'entry', 'create'),
    });
    await flushMicrotasks();
    expect(client.chartManager.getDimensions()).toEqual(zero);
    expect(socket.sent).toHaveLength(2);
    expect(input(socket, 1)).toMatchObject({
      type: 'ui_applied',
      status: 'applied',
      chart: {
        context: { chartDimensions: usable },
        layout: { type: 'tiling' },
        instances: [{ instanceId: 'entry' }],
      },
      actionOutcomes: [{ ok: true }],
    });
    finish(socket);
    expect((await ticket.result).status).toBe('applied');
    client.chartManager.setDimensions(usable);
    const next = client.enqueueIntent('next turn after recovery');
    await flushMicrotasks();
    expect(input(socket, 2)).toMatchObject({
      type: 'chart_request',
      request: {
        instances: [{ instanceId: 'entry' }],
        context: {
          updateReasons: [
            { type: 'user_intent', intent: 'next turn after recovery' },
          ],
        },
      },
    });
    await client.dispose();
    await next.result;
    expect(write).toHaveBeenCalledTimes(1);
  });

  test('a socket throw after handoff leaves the batch unknown and fences dependent submissions', async () => {
    const { client, socket } = await setup();
    const send = socket.send.bind(socket);
    const handoffError = new Error('Fixture serialization unavailable');
    client.scheduleUpdate(pendingMutation);
    const first = client.enqueueIntent('possibly delivered');
    const queued = client.enqueueIntent('dependent intent');
    socket.send = (data) => {
      send(data);
      throw handoffError;
    };
    expect(await first.result).toMatchObject({
      status: 'unknown',
      error: { message: handoffError.message },
    });
    expect(await queued.result).not.toMatchObject({ status: 'applied' });
    await expect(client.processIntent('later intent')).rejects.toThrow();
    expect(socket.sent).toHaveLength(1);
    expect(input(socket, 0)).toMatchObject({
      type: 'chart_request',
      request: {
        context: {
          updateReasons: [
            pendingMutation,
            { type: 'user_intent', intent: 'possibly delivered' },
          ],
        },
      },
    });

    const process = mock(async ({ id }: ChartRequestMessage) =>
      createMockEmptyResponse(id),
    );
    client.setConnector(createMockConnector({ process }));
    await client.connect();
    expect(await client.flushUpdates()).toBeNull();
    await client.processIntent('new intent on replacement');
    expect(process).toHaveBeenCalledTimes(1);
    expect(process.mock.calls[0][0].request.context.updateReasons).toEqual([
      { type: 'user_intent', intent: 'new intent on replacement' },
    ]);
  });

  test.each([
    'wrong input',
    'missing input',
    'run scoped',
    'change scoped',
    'already accepted',
    'unknown code',
  ])(
    'an ambiguous refusal (%s) cannot reopen native admission',
    async (scenario) => {
      const clock = FakeTimers.install();
      try {
        const { client, connector, socket } = await setup(100);
        const first = client.enqueueIntent('show the order');
        await flushMicrotasks();
        const request = input(socket, 0);
        if (request.type !== 'chart_request')
          throw new Error('Missing request');
        if (scenario === 'already accepted') accept(socket);
        emit(socket, {
          type: 'error',
          version: AGENT_WIRE_VERSION,
          ...(scenario === 'missing input'
            ? {}
            : {
                inputId:
                  scenario === 'wrong input'
                    ? MessageId('other')
                    : request.inputId,
              }),
          ...(scenario === 'run scoped' ? { runId } : {}),
          ...(scenario === 'change scoped' ? { changeId } : {}),
          code:
            scenario === 'unknown code'
              ? 'unrecognized_failure'
              : 'connection_busy',
          error: 'Cannot confirm what happened.',
        });
        if (scenario === 'unknown code') {
          await clock.tickAsync(99);
          expect(first.store.state.status).toBe('processing');
          await clock.tickAsync(1);
        }
        expect((await first.result).status).toBe('unknown');
        await expect(
          connector.process({ ...buildEnvelope(MessageId()), sessionId }),
        ).rejects.toThrow();
        expect(socket.sent).toHaveLength(1);
      } finally {
        clock.uninstall();
      }
    },
  );

  for (const code of [
    'ui_ack_timeout',
    'ui_apply_unknown',
    'planning_failed',
    'CancellationError',
    'unrecognized_failure',
  ]) {
    test(`a ${code} terminal before UI delivery cannot reopen admission`, async () => {
      const { client, connector, socket } = await setup(100);
      const ticket = client.enqueueIntent('write');
      await flushMicrotasks();
      accept(socket);
      finish(socket, code);
      expect((await ticket.result).status).toBe('unknown');
      await expect(
        connector.process({ ...buildEnvelope(MessageId()), sessionId }),
      ).rejects.toThrow();
      expect(socket.sent).toHaveLength(1);
    });
  }

  test.each([
    { code: 'ProviderError', paired: false },
    { code: 'UnfamiliarPlannerDiagnostic', paired: false },
    { code: 'planning_timeout', paired: true },
  ])(
    'a definite $code planning refusal permits a fresh request',
    async ({ code, paired }) => {
      const { client, socket } = await setup();
      const ticket = client.enqueueIntent('first');
      await flushMicrotasks();
      const request = accept(socket);
      if (paired) {
        const timeout = {
          ...planningError,
          code,
          inputId: request.inputId,
          changeId: undefined,
        };
        emit(socket, timeout);
        emit(socket, {
          type: 'history',
          version: AGENT_WIRE_VERSION,
          entry: {
            kind: 'injection',
            id: MessageId('independent-entry'),
            sessionId,
            timestamp: 1,
            content: 'Session history changed.',
          },
        });
        emit(socket, timeout);
        await flushMicrotasks();
        expect(ticket.store.state.status).toBe('processing');
      }
      finish(socket, code, runId, true);
      expect(await ticket.result).toMatchObject({
        status: 'unknown',
        error: { code, message: paired ? planningError.error : code },
      });
      expect(socket.sent).toHaveLength(1);
      const next = client.enqueueIntent('fresh');
      await flushMicrotasks();
      expect(accept(socket, 1).request.context.updateReasons).toEqual([
        { type: 'user_intent', intent: 'fresh' },
      ]);
      await client.dispose();
      await next.result;
    },
  );

  test.each([
    'no acceptance',
    'wrong error run',
    'wrong error input',
    'missing change ID',
    'unknown error code',
    'conflicting second error',
    'UI delivery',
    'wrong terminal run',
    'success terminal',
    'missing terminal',
  ] as const)('%s cannot prove a pre-application refusal', async (scenario) => {
    const clock = FakeTimers.install();
    try {
      const { client, socket } = await setup(100);
      const write = mock(() => ok(undefined));
      client.commandProcessor.registerRunner(InstanceId('entry'), {
        create: write,
      });
      const ticket = client.enqueueIntent('write');
      await flushMicrotasks();
      const request = input(socket, 0);
      if (request.type !== 'chart_request') throw new Error('Missing request');
      if (scenario !== 'no acceptance') accept(socket);
      await clock.tickAsync(60);
      emit(socket, {
        ...planningError,
        runId: scenario === 'wrong error run' ? RunId('other') : runId,
        inputId:
          scenario === 'wrong error input' ? MessageId('other') : undefined,
        changeId: scenario === 'missing change ID' ? undefined : changeId,
        code:
          scenario === 'unknown error code'
            ? 'unrecognized_failure'
            : planningError.code,
      });

      const change = {
        type: 'ui_change',
        version: AGENT_WIRE_VERSION,
        runId,
        changeId,
        response: createMockResponse(request.inputId, 'entry', 'create'),
      } as const;
      switch (scenario) {
        case 'conflicting second error':
          emit(socket, { ...planningError, changeId: ChangeId('other') });
          break;
        case 'UI delivery':
          emit(socket, change);
          break;
        case 'wrong terminal run':
          finish(socket, planningError.code, RunId('other'));
          break;
        case 'success terminal':
          finish(socket);
          break;
        case 'missing terminal':
        case 'unknown error code':
          await clock.tickAsync(39);
          expect(ticket.store.state.status).toBe('processing');
          await clock.tickAsync(1);
          break;
      }

      await flushMicrotasks();
      expect(ticket.store.state.status).toBe('unknown');
      if (scenario === 'missing terminal' || scenario === 'unknown error code')
        expect(await ticket.result).toMatchObject({
          error: { message: 'Native agent planning timed out' },
        });
      finish(socket, planningError.code);
      emit(socket, change);
      expect(
        (await client.enqueueIntent('fresh explicit attempt').result).status,
      ).toBe('unknown');
      expect(socket.sent).toHaveLength(1);
      expect(write).not.toHaveBeenCalled();
    } finally {
      clock.uninstall();
    }
  });

  test.each(['matching', 'mismatched'] as const)(
    'a %s terminal code determines whether a planning diagnostic permits the next request',
    async (comparison) => {
      const { client, socket } = await setup();
      const ticket = client.enqueueIntent('plan the change');
      await flushMicrotasks();
      const request = accept(socket);
      emit(socket, {
        type: 'error',
        version: AGENT_WIRE_VERSION,
        inputId: request.inputId,
        runId,
        code: planningError.code,
        error: planningError.error,
      });
      finish(
        socket,
        comparison === 'matching' ? planningError.code : 'ValidationError',
        runId,
        true,
      );
      await ticket.result;
      expect(socket.sent).toHaveLength(1);
      const next = client.enqueueIntent('fresh request');
      await flushMicrotasks();
      expect(socket.sent).toHaveLength(comparison === 'matching' ? 2 : 1);
      if (comparison === 'matching') {
        const nextRun = RunId('next-run');
        accept(socket, 1, nextRun);
        finish(socket, 'ValidationError', nextRun, true);
      }
      await next.result;
    },
  );

  test.each(
    loopEvents.flatMap((event) => [
      { event, type: event.type, stage: 'planning refusal', applied: false },
      { event, type: event.type, stage: 'applied ack', applied: true },
    ]),
  )(
    'same-run $type contradicts a UI-only $stage and stops admission',
    async ({ event, applied }) => {
      const { client, socket } = await setup();
      const write = mock(() => ok(undefined));
      client.commandProcessor.registerRunner(InstanceId('entry'), {
        create: write,
      });
      const first = client.enqueueIntent('write');
      await flushMicrotasks();
      const request = accept(socket);
      const change = {
        type: 'ui_change',
        version: AGENT_WIRE_VERSION,
        runId,
        changeId,
        response: createMockResponse(request.inputId, 'entry', 'create'),
      } as const;
      if (applied) {
        emit(socket, change);
        await flushMicrotasks();
        expect(input(socket, 1)).toMatchObject({
          type: 'ui_applied',
          changeId,
          status: 'applied',
          actionOutcomes: [{ ok: true }],
        });
        expect(write).toHaveBeenCalledTimes(1);
      } else {
        emit(socket, planningError);
      }
      await flushMicrotasks();
      expect(first.store.state.status).toBe('processing');
      emit(socket, event);
      finish(socket, applied ? 'planning_failed' : planningError.code);
      const result = await first.result;
      emit(socket, change);
      await flushMicrotasks();
      const next = client.processIntent('fresh explicit attempt');
      void next.catch(() => {});
      await flushMicrotasks();
      expect(socket.sent).toHaveLength(applied ? 2 : 1);
      expect(result).toMatchObject({
        status: 'unknown',
        error: { message: `Unexpected native agent ${event.type} event` },
      });
      await expect(next).rejects.toThrow(
        `Unexpected native agent ${event.type} event`,
      );
      expect(write).toHaveBeenCalledTimes(applied ? 1 : 0);
    },
  );

  test('a dependent request waits for the write and its acknowledgment, then captures the changed Chart', async () => {
    const { client, socket } = await setup();
    let completeWrite = () => {};
    let writes = 0;
    const writing = new Promise<void>((resolve) => {
      completeWrite = resolve;
    });
    client.commandProcessor.registerRunner(InstanceId('entry'), {
      create: async () => {
        await writing;
        writes++;
        return ok(undefined);
      },
    });
    const first = client.enqueueIntent('create an entry');
    await flushMicrotasks();
    const request = input(socket, 0);
    expect(request.type).toBe('chart_request');
    if (request.type !== 'chart_request') throw new Error('Missing snapshot');
    expect(request.request.context.updateReasons).toEqual([
      { type: 'user_intent', intent: 'create an entry' },
    ]);
    emit(socket, {
      type: 'accepted',
      version: AGENT_WIRE_VERSION,
      inputId: request.inputId,
      runId,
      disposition: 'ui_only',
      ack: 'Working',
    });
    emit(socket, {
      type: 'ui_change',
      version: AGENT_WIRE_VERSION,
      runId,
      changeId,
      response: createMockResponse(request.inputId, 'entry', 'create'),
    });
    await flushMicrotasks();
    const next = client.enqueueIntent('use the entry');
    await flushMicrotasks();
    expect(writes).toBe(0);
    expect(socket.sent).toHaveLength(1);
    completeWrite();
    await flushMicrotasks();
    expect(writes).toBe(1);
    expect(input(socket, 1)).toMatchObject({
      type: 'ui_applied',
      changeId,
      status: 'applied',
      actionOutcomes: [{ ok: true }],
      chart: {
        context: { updateReasons: [] },
        instances: [{ instanceId: 'entry' }],
      },
    });
    expect(socket.sent).toHaveLength(2);
    finish(socket);
    expect((await first.result).status).toBe('applied');
    await flushMicrotasks();
    expect(input(socket, 2)).toMatchObject({
      type: 'chart_request',
      request: {
        instances: [{ instanceId: 'entry' }],
        context: {
          updateReasons: [{ type: 'user_intent', intent: 'use the entry' }],
        },
      },
    });
    expect(writes).toBe(1);
    await client.dispose();
    await next.result;
  });

  test('duplicate UI delivery executes a non-idempotent write only once', async () => {
    const { client, connector, socket } = await setup();
    const conversationEvent = mock(() => {});
    connector.onEvent(conversationEvent);
    const write = mock(() => ok(undefined));
    client.commandProcessor.registerRunner(InstanceId('entry'), {
      create: write,
    });
    const ticket = client.enqueueIntent('write');
    await flushMicrotasks();
    const request = accept(socket);
    const change = {
      type: 'ui_change' as const,
      version: AGENT_WIRE_VERSION,
      runId,
      changeId,
      response: createMockResponse(request.inputId, 'entry', 'create'),
    };
    emit(socket, change);
    emit(socket, change);
    await flushMicrotasks();
    emit(socket, change);
    finish(socket);
    expect((await ticket.result).status).toBe('applied');
    emit(socket, change);
    await flushMicrotasks();
    expect(write).toHaveBeenCalledTimes(1);
    expect(socket.sent).toHaveLength(2);
    expect(conversationEvent).not.toHaveBeenCalled();
  });

  test.each(['input', 'change', 'acknowledgment', 'outcomes'] as const)(
    'contradictory terminal %s evidence cannot release dependent writes',
    async (fault) => {
      const { client, socket } = await setup();
      const write = mock(() => ok(undefined));
      client.commandProcessor.registerRunner(InstanceId('entry'), {
        create: write,
      });
      const first = client.enqueueIntent('write once');
      await flushMicrotasks();
      const request = accept(socket);
      emit(socket, {
        type: 'ui_change',
        version: AGENT_WIRE_VERSION,
        runId,
        changeId,
        response: createMockResponse(request.inputId, 'entry', 'create'),
      });
      await flushMicrotasks();
      const ack = input(socket, 1);
      if (ack.type !== 'ui_applied')
        throw new Error('Missing application evidence');
      const next = client.enqueueIntent('dependent write');
      emit(socket, {
        type: 'finished',
        version: AGENT_WIRE_VERSION,
        runId,
        ok: true,
        reason: 'completed',
        metrics: {
          turns: 0,
          elapsedMs: 1,
          inputTokens: 0,
          outputTokens: 0,
          toolCalls: { requested: 0, admitted: 0 },
        },
        uiSettlement: {
          inputId:
            fault === 'input' ? MessageId('foreign-input') : request.inputId,
          application: {
            status: 'applied',
            changeId:
              fault === 'change' ? ChangeId('foreign-change') : ack.changeId,
            acknowledgment: {
              id:
                fault === 'acknowledgment'
                  ? MessageId('foreign-ack')
                  : ack.acknowledgmentId,
              actions: fault === 'outcomes' ? [] : [true],
            },
          },
          goals: [],
          continuation: 'safe',
        },
      });
      expect((await first.result).status).toBe('unknown');
      expect(next.store.state.status).toBe('queued');
      expect(socket.sent).toHaveLength(2);
      expect(write).toHaveBeenCalledTimes(1);
    },
  );

  test.each(['ui_apply_unknown', 'planning_failed'])(
    'positional evidence stays unknown after %s',
    async (code) => {
      const { client, connector, socket } = await setup();
      let writes = 0;
      client.commandProcessor.registerRunner(InstanceId('entry'), {
        create: () =>
          ++writes === 1 ? ok(undefined) : err(new Error('write uncertain')),
      });
      client.commandProcessor.registerRunner(InstanceId('other'), {
        create: () => ok(undefined),
      });
      const ticket = client.enqueueIntent('three writes');
      await flushMicrotasks();
      const request = accept(socket);
      const response = createMockResponse(request.inputId, 'entry', 'create');
      const other = createMockResponse(request.inputId, 'other', 'create');
      if (response.layout.type !== 'tiling' || other.layout.type !== 'tiling')
        throw new Error('Expected tiling');
      emit(socket, {
        type: 'ui_change',
        version: AGENT_WIRE_VERSION,
        runId,
        changeId,
        response: {
          ...response,
          layout: {
            ...response.layout,
            instances: [
              ...response.layout.instances,
              ...other.layout.instances,
            ],
          },
          executionPlan: [
            ...response.executionPlan,
            ...other.executionPlan,
            ...response.executionPlan,
          ],
        },
      });
      await flushMicrotasks();
      expect(input(socket, 1)).toMatchObject({
        type: 'ui_applied',
        status: 'unknown',
        actionOutcomes: [{ ok: true }, { ok: true }, { ok: false }],
      });
      finish(socket, code);
      expect((await ticket.result).status).toBe('unknown');
      await expect(
        connector.process({ ...buildEnvelope(MessageId()), sessionId }),
      ).rejects.toThrow(code);
      expect(socket.sent).toHaveLength(2);
      expect(writes).toBe(2);
    },
  );

  test('acknowledgment reports observed geometry and retained Instances while the next request uses the desired mode', async () => {
    const { client, connector, socket } = await setup(
      30_000,
      vesselWithTransition(),
    );
    const settlement = spyOn(connector, 'applicationSettled');
    const dimensions = client.chartManager.getDimensions();
    const ticket = client.enqueueIntent('show entry');
    await flushMicrotasks();
    const request = accept(socket);
    const response = createMockResponse(request.inputId, 'entry', 'create');
    const hidden = createMockResponse(request.inputId, 'hidden', 'create');
    if (response.layout.type !== 'tiling' || hidden.layout.type !== 'tiling')
      throw new Error('Expected tiling');
    const layout = {
      ...response.layout,
      tree: [tilingLeafToken(InstanceId('entry'))],
      instances: [...response.layout.instances, ...hidden.layout.instances],
    };
    client.setLayoutMode('grid');
    client.chartManager.setDimensions(resizedDimensions);
    client.scheduleUpdate(pendingMutation);
    client.commandProcessor.registerRunner(InstanceId('entry'), {
      create: () => ok(undefined),
    });
    emit(socket, {
      type: 'ui_change',
      version: AGENT_WIRE_VERSION,
      runId,
      changeId,
      response: { ...response, layout },
    });
    await flushMicrotasks();
    const instances = [
      { ...layout.instances[0], variant: 'written' },
      layout.instances[1],
    ];
    expect(input(socket, 1)).toMatchObject({
      type: 'ui_applied',
      changeId,
      status: 'applied',
      actionOutcomes: [{ ok: true }],
      chart: {
        context: {
          layoutMode: 'tiling',
          chartDimensions: resizedDimensions,
          updateReasons: [],
        },
        layout: { ...layout, instances },
        instances,
        vessels: [{ id: 'vessel-1', variants: { written: {} } }],
      },
    });
    expect(settlement).toHaveBeenCalledTimes(1);
    expect(settlement.mock.calls[0][0]).toMatchObject({
      requestId: request.inputId,
      chart: {
        layoutMode: 'tiling',
        chartDimensions: resizedDimensions,
        layout: {
          type: 'tiling',
          tree: layout.tree,
          instances: [instances[0]],
        },
        instances: [instances[0]],
      },
      chartRequest: {
        context: { layoutMode: 'tiling', chartDimensions: resizedDimensions },
        layout: { ...layout, instances },
        instances,
      },
    });
    expect(client.getConfig().layoutMode).toBe('grid');
    const next = client.enqueueIntent('next');
    finish(socket);
    expect((await ticket.result).status).toBe('applied');
    await flushMicrotasks();
    expect(input(socket, 2)).toMatchObject({
      type: 'chart_request',
      request: {
        context: {
          layoutMode: 'grid',
          updateReasons: expect.arrayContaining([
            {
              type: 'chart_resize',
              previous: dimensions,
              current: resizedDimensions,
            },
            pendingMutation,
            { type: 'user_intent', intent: 'next' },
          ]),
        },
        instances,
        layout: { type: 'grid', positions: [] },
      },
    });
    await client.dispose();
    await next.result;
  });

  test.each(['ui_apply_failed', 'planning_failed', 'reused response'])(
    'a refused Layout followed by %s runs no Actions',
    async (code) => {
      const { client, socket } = await setup();
      const write = mock(() => ok(undefined));
      client.commandProcessor.registerRunner(InstanceId('entry'), {
        create: write,
      });
      const ticket = client.enqueueIntent('invalid layout');
      await flushMicrotasks();
      const request = accept(socket);
      const response = createMockResponse(request.inputId, 'entry', 'create');
      if (response.layout.type !== 'tiling') throw new Error('Expected tiling');
      emit(socket, {
        type: 'ui_change',
        version: AGENT_WIRE_VERSION,
        runId,
        changeId,
        response: {
          ...response,
          layout: {
            ...response.layout,
            tree: [
              'V',
              tilingLeafToken(InstanceId('entry')),
              tilingLeafToken(InstanceId('entry')),
            ],
          },
        },
      });
      await flushMicrotasks();
      expect(input(socket, 1)).toMatchObject({
        type: 'ui_applied',
        status: 'failed',
        actionOutcomes: [],
        chart: { instances: [] },
      });
      finish(socket, code === 'reused response' ? 'ui_apply_failed' : code);
      expect(write).not.toHaveBeenCalled();
      if (code === 'planning_failed') {
        expect((await ticket.result).status).toBe('unknown');
        await expect(
          client.processIntent('fresh explicit attempt'),
        ).rejects.toThrow();
        expect(socket.sent).toHaveLength(2);
        return;
      }
      expect(await ticket.result).toMatchObject({
        status: 'failed',
        agentOutcome: {
          type: 'finished',
          uiSettlement: { inputId: request.inputId },
        },
      });
      if (code === 'reused response') {
        const delivered = client.requestCoordinator.lastResponse;
        if (!delivered) throw new Error('Missing delivered response');
        const process = mock(
          async (_request: ChartRequestMessage) => delivered,
        );
        client.setConnector(createMockConnector({ process }));
        await client.connect();
        const result = await client.enqueueIntent('different queued request')
          .result;
        expect(process.mock.calls[0][0].id).not.toBe(request.inputId);
        expect(result.status).toBe('unknown');
        expect(result).not.toHaveProperty('agentOutcome');
        expect(write).not.toHaveBeenCalled();
        return;
      }
      const next = client.enqueueIntent('try a different layout');
      await flushMicrotasks();
      expect(socket.sent).toHaveLength(3);
      await client.dispose();
      await next.result;
    },
  );

  test.each([
    'queued exact',
    'queued detached copy',
    'queued mutated envelope',
    'same request id on another send',
    'immediate shallow copy',
    'flush shallow copy with rewritten id',
  ] as const)(
    'keeps a completed native response with its originating request: %s',
    async (scenario) => {
      const { client, connector, socket } = await setup();
      const forward = connector.process.bind(connector);
      const nativeProcess = spyOn(connector, 'process').mockImplementation(
        async (message) => ({
          ...(await forward(structuredClone(message))),
          userMessage: 'Localized reply',
        }),
      );
      const write = mock(() => ok(undefined));
      client.commandProcessor.registerRunner(InstanceId('entry'), {
        create: write,
      });
      const first = client.enqueueIntent('create once');
      await flushMicrotasks();
      const original = accept(socket);
      emit(socket, {
        type: 'ui_change',
        version: AGENT_WIRE_VERSION,
        runId,
        changeId,
        response: createMockResponse(original.inputId, 'entry', 'create'),
      });
      await flushMicrotasks();
      expect(input(socket, 1)).toMatchObject({ type: 'ui_applied' });
      finish(socket);
      const firstResult = await first.result;
      if (firstResult.status !== 'applied')
        throw new Error('The originating request did not apply');
      expect(firstResult.response.userMessage).toBe('Localized reply');

      const delivered = client.requestCoordinator.lastResponse;
      if (!delivered) throw new Error('Missing delivered response');
      const process = mock(async (message: ChartRequestMessage) => {
        if (scenario === 'queued mutated envelope') {
          const nextId = message.id;
          Object.assign(message, { id: original.inputId });
          return Object.assign(delivered, { requestId: nextId });
        }
        if (
          scenario === 'queued exact' ||
          scenario === 'same request id on another send'
        )
          return delivered;
        if (scenario === 'immediate shallow copy') return { ...delivered };
        if (scenario === 'queued detached copy')
          return structuredClone(delivered);
        return { ...delivered, requestId: message.id };
      });
      const applicationSettled = mock(async () => {});
      client.setConnector(createMockConnector({ process, applicationSettled }));
      await client.connect();
      const received = mock(() => {});
      client.requestCoordinator.events.on('processing_completed', received);
      const previous = client.requestCoordinator.lastResponse;
      const previousChart = client.getStructuralSnapshot();

      if (scenario === 'same request id on another send') {
        const sameEnvelope = nativeProcess.mock.calls[0][0];
        await expect(
          client.requestCoordinator.send(sameEnvelope),
        ).rejects.toThrow();
        expect(process.mock.calls[0][0].id).toBe(original.inputId);
      } else if (scenario === 'immediate shallow copy') {
        await expect(
          client.processIntent('different request'),
        ).rejects.toThrow();
      } else if (scenario === 'flush shallow copy with rewritten id') {
        client.scheduleUpdate(pendingMutation);
        await expect(client.flushUpdates()).rejects.toThrow();
        expect(await client.flushUpdates()).toBeNull();
      } else {
        const second = client.enqueueIntent('different request');
        const result = await second.result;
        expect(result).toMatchObject({ status: 'unknown' });
        expect(result).not.toHaveProperty('agentOutcome');
        expect(result).not.toHaveProperty('response');
        expect(
          client.requestOutcomes.store.state.outcomes[second.id]?.actions,
        ).toEqual([]);
      }

      expect(write).toHaveBeenCalledTimes(1);
      expect(socket.sent).toHaveLength(2);
      expect(client.getStructuralSnapshot()).toEqual(previousChart);
      expect(process).toHaveBeenCalledTimes(1);
      expect(received).not.toHaveBeenCalled();
      expect(applicationSettled).not.toHaveBeenCalled();
      expect(client.requestCoordinator.lastResponse).toBe(previous);
      expect(await firstResult.response.agentResult).toMatchObject({
        uiSettlement: { inputId: original.inputId },
      });
    },
  );

  test.each(['layout', 'executionPlan'] as const)(
    'an independent ordinary response can share just the native %s',
    async (component) => {
      const { client, connector, socket } = await setup();
      const forward = connector.process.bind(connector);
      const delivered =
        Promise.withResolvers<Awaited<ReturnType<typeof forward>>>();
      const release = Promise.withResolvers<void>();
      spyOn(connector, 'process').mockImplementation(async (message) => {
        const response = await forward(message);
        delivered.resolve(response);
        await release.promise;
        return response;
      });
      const ticket = client.enqueueIntent('native owner');
      await flushMicrotasks();
      const native = accept(socket);
      emit(socket, {
        type: 'ui_change',
        version: AGENT_WIRE_VERSION,
        runId,
        changeId,
        response: createMockEmptyResponse(native.inputId),
      });
      const response = await delivered.promise;
      const ordinary = new Orchestrator(
        createMockConnector({
          process: async ({ id }) => ({
            ...createMockEmptyResponse(id),
            [component]: response[component],
          }),
        }),
      );
      clients.push(ordinary);
      await ordinary.connect();
      const independent =
        await ordinary.enqueueIntent('ordinary request').result;
      release.resolve();
      await flushMicrotasks();
      finish(socket);
      const owned = await ticket.result;
      expect(independent.status).toBe('applied');
      expect(owned.status).toBe('applied');
      if (independent.status === 'applied')
        expect(independent.response.agentResult).toBeUndefined();
    },
  );

  test.each(['synchronous', 'after await'] as const)(
    'a transparent decorator preserves native ownership through enrichment %s',
    async (mode) => {
      class EnrichingConnector extends WebSocketConnector {
        override async process(message: ChartRequestMessage) {
          if (mode === 'after await') await Promise.resolve();
          return super.process({
            ...message,
            request: {
              ...message.request,
              context: {
                ...message.request.context,
                updateReasons: [
                  ...message.request.context.updateReasons,
                  { type: 'user_intent', intent: 'Enriched context' },
                ],
              },
            },
          });
        }
      }
      const native = new EnrichingConnector({
        url: 'ws://test',
        protocol: 'agent',
      });
      const connector = new Proxy(native, {
        get(target, key) {
          const member = Reflect.get(target, key, target);
          return typeof member === 'function' ? member.bind(target) : member;
        },
      });
      const client = new Orchestrator(connector, {
        sessionId,
        vessels: [createMockResponseVessel('create')],
      });
      clients.push(client);
      const connecting = client.connect();
      await flushMicrotasks();
      const socket = FakeWebSocket.instances.at(-1);
      if (!socket) throw new Error('Missing socket');
      socket.emitOpen();
      await connecting;
      const write = mock(() => ok(undefined));
      client.commandProcessor.registerRunner(InstanceId('entry'), {
        create: write,
      });
      const ticket = client.enqueueIntent('show today');
      await flushMicrotasks();
      const request = accept(socket);
      expect(request.request.context.updateReasons).toContainEqual({
        type: 'user_intent',
        intent: 'Enriched context',
      });
      emit(socket, {
        type: 'ui_change',
        version: AGENT_WIRE_VERSION,
        runId,
        changeId,
        response: createMockResponse(request.inputId, 'entry', 'create'),
      });
      await flushMicrotasks();
      expect(write).toHaveBeenCalledTimes(1);
      expect(socket.sent).toHaveLength(2);
      expect(input(socket, 1).type).toBe('ui_applied');
      finish(socket);
      const result = await ticket.result;
      if (result.status !== 'applied')
        throw new Error('Expected native settlement');
      expect(await result.response.agentResult).toMatchObject({
        uiSettlement: { inputId: request.inputId },
      });
    },
  );

  test('a different active send cannot forward another send’s enriched envelope', async () => {
    const { client, connector, socket } = await setup();
    const request = { ...buildEnvelope(MessageId()), sessionId };
    const captured = Promise.withResolvers<ChartRequestMessage>();
    const ordinaryReply =
      Promise.withResolvers<Awaited<ReturnType<typeof connector.process>>>();
    const other = new Orchestrator(
      createMockConnector({
        process: (message) => {
          captured.resolve(message);
          return ordinaryReply.promise;
        },
      }),
    );
    clients.push(other);
    await other.connect();
    const otherSend = other.requestCoordinator.send(request);
    const borrowed = await captured.promise;
    const forward = connector.process.bind(connector);
    spyOn(connector, 'process').mockImplementation(() =>
      forward({ ...borrowed }),
    );
    const second = client.requestCoordinator.send(request);
    void second.catch(() => {});
    await flushMicrotasks();
    expect(socket.sent).toHaveLength(0);
    await expect(second).rejects.toThrow('belongs to another send');
    expect(client.requestCoordinator.lastResponse).toBeNull();
    const ordinary = createMockEmptyResponse(request.id);
    ordinaryReply.resolve(ordinary);
    expect(await otherSend).toBe(ordinary);
  });

  test.each(['exact', 'value copy'] as const)(
    'native forwarding with concurrent sends using the same wire ID: %s',
    async (mode) => {
      const { client, connector, socket } = await setup();
      const request = { ...buildEnvelope(MessageId()), sessionId };
      const ordinaryReply =
        Promise.withResolvers<Awaited<ReturnType<typeof connector.process>>>();
      const otherProcess = mock(
        (_message: ChartRequestMessage) => ordinaryReply.promise,
      );
      const other = new Orchestrator(
        createMockConnector({
          process: otherProcess,
        }),
      );
      clients.push(other);
      await other.connect();
      const otherSend = other.requestCoordinator.send(request);

      const forward = connector.process.bind(connector);
      if (mode === 'value copy') {
        spyOn(connector, 'process').mockImplementation((message) =>
          forward(structuredClone(message)),
        );
      }

      const owned = client.requestCoordinator.send(request);
      const accepted = accept(socket);
      emit(socket, {
        type: 'ui_change',
        version: AGENT_WIRE_VERSION,
        runId,
        changeId,
        response: createMockEmptyResponse(accepted.inputId),
      });
      const delivered = await owned;
      expect(delivered.requestId).toBe(request.id);
      ordinaryReply.resolve(delivered);
      await expect(otherSend).rejects.toThrow('does not belong');
      expect(other.requestCoordinator.lastResponse).toBeNull();
      if (!connector.applicationSettled)
        throw new Error('Missing native acknowledgment hook');
      const acknowledgment = connector.applicationSettled({
        requestId: request.id,
        result: { status: 'applied' },
        actions: [],
        chart: client.getStructuralSnapshot(),
        chartRequest: request.request,
      });
      await flushMicrotasks();
      expect(input(socket, 1).type).toBe('ui_applied');
      finish(socket);
      await acknowledgment;
      const borrowed = otherProcess.mock.calls[0][0];
      await expect(forward(borrowed)).rejects.toThrow(
        'input ID has already been retired',
      );
      await expect(forward({ ...borrowed, id: MessageId() })).rejects.toThrow(
        'no longer active',
      );
      expect(socket.sent).toHaveLength(2);
    },
  );

  test.each(['other connector', 'same connector'] as const)(
    'a live direct response cannot be claimed by a waiting send on the %s',
    async (mode) => {
      const { client, connector, socket } = await setup();
      const forward = connector.process.bind(connector);
      const outgoing = Promise.withResolvers<ChartRequestMessage>();
      const reply =
        Promise.withResolvers<Awaited<ReturnType<typeof forward>>>();
      const process = (message: ChartRequestMessage) => {
        outgoing.resolve(message);
        return reply.promise;
      };
      const waiting =
        mode === 'same connector'
          ? client
          : new Orchestrator(createMockConnector({ process }), { sessionId });
      if (mode === 'same connector') {
        spyOn(connector, 'process').mockImplementation(process);
      } else {
        clients.push(waiting);
        await waiting.connect();
      }
      const ticket = waiting.enqueueIntent('coordinated request');
      const message = await outgoing.promise;
      const direct = forward(structuredClone(message));
      accept(socket);
      emit(socket, {
        type: 'ui_change',
        version: AGENT_WIRE_VERSION,
        runId,
        changeId,
        response: createMockEmptyResponse(message.id),
      });
      reply.resolve(await direct);
      await flushMicrotasks();
      expect(waiting.requestCoordinator.lastResponse).toBeNull();
      expect(await ticket.result).toMatchObject({ status: 'unknown' });
      expect(socket.sent).toHaveLength(1);
    },
  );

  test.each(['exact', 'value copy'] as const)(
    'native forwarding after an asynchronous boundary: %s',
    async (mode) => {
      const { client, connector, socket } = await setup();
      const forward = connector.process.bind(connector);
      spyOn(connector, 'process').mockImplementation(async (message) => {
        await Promise.resolve();
        return forward(mode === 'exact' ? message : structuredClone(message));
      });
      const request = { ...buildEnvelope(MessageId()), sessionId };
      const sent = client.requestCoordinator.send(request);
      void sent.catch(() => {});
      await flushMicrotasks();
      accept(socket);
      emit(socket, {
        type: 'ui_change',
        version: AGENT_WIRE_VERSION,
        runId,
        changeId,
        response: createMockEmptyResponse(request.id),
      });
      if (mode === 'exact')
        expect(await sent).toMatchObject({ requestId: request.id });
      else await expect(sent).rejects.toThrow('does not belong');
      expect(socket.sent).toHaveLength(1);
      expect(client.requestCoordinator.lastResponse?.requestId).toBe(
        mode === 'exact' ? request.id : undefined,
      );
    },
  );

  test.each(['settlement started', 'timeout', 'retirement'] as const)(
    'a withheld native response is no longer eligible after %s',
    async (mode) => {
      const clock = FakeTimers.install();
      try {
        const { client, connector, socket } = await setup(100);
        const forward = connector.process.bind(connector);
        const delivered =
          Promise.withResolvers<Awaited<ReturnType<typeof forward>>>();
        const release = Promise.withResolvers<void>();
        let outgoing: ChartRequestMessage | undefined;
        spyOn(connector, 'process').mockImplementation(async (message) => {
          outgoing = message;
          const response = await forward(message);
          delivered.resolve(response);
          await release.promise;
          return response;
        });
        const ticket = client.enqueueIntent('withheld response');
        await flushMicrotasks();
        const request = accept(socket);
        emit(socket, {
          type: 'ui_change',
          version: AGENT_WIRE_VERSION,
          runId,
          changeId,
          response: createMockEmptyResponse(request.inputId),
        });
        await delivered.promise;
        if (!outgoing) throw new Error('Missing outgoing request');
        let acknowledgment: Promise<void> | undefined;
        if (mode === 'settlement started') {
          if (!connector.applicationSettled)
            throw new Error('Missing native acknowledgment hook');
          acknowledgment = connector.applicationSettled({
            requestId: request.inputId,
            result: { status: 'applied' },
            actions: [],
            chart: client.getStructuralSnapshot(),
            chartRequest: {
              ...outgoing.request,
              context: { ...outgoing.request.context, updateReasons: [] },
            },
          });
          await flushMicrotasks();
          expect(input(socket, 1).type).toBe('ui_applied');
        } else if (mode === 'timeout') {
          await clock.tickAsync(101);
        } else {
          await connector.disconnect();
        }
        release.resolve();
        await flushMicrotasks();
        expect(client.requestCoordinator.lastResponse).toBeNull();
        expect(await ticket.result).toMatchObject({ status: 'unknown' });
        if (acknowledgment) {
          finish(socket);
          await acknowledgment;
        }
        expect(socket.sent).toHaveLength(acknowledgment ? 2 : 1);
      } finally {
        clock.uninstall();
      }
    },
  );

  test.each(['before ack', 'foreign run', 'dropped terminal'] as const)(
    'a planning_failed terminal (%s) cannot confirm a write',
    async (scenario) => {
      const clock = FakeTimers.install();
      const writeGate = Promise.withResolvers<void>();
      try {
        const { client, socket } = await setup(100);
        let writes = 0;
        client.commandProcessor.registerRunner(InstanceId('entry'), {
          create: async () => {
            writes++;
            await writeGate.promise;
            return ok(undefined);
          },
        });
        const ticket = client.enqueueIntent('write');
        await flushMicrotasks();
        const request = accept(socket);
        const change = {
          type: 'ui_change',
          version: AGENT_WIRE_VERSION,
          runId,
          changeId,
          response: createMockResponse(request.inputId, 'entry', 'create'),
        } as const;
        emit(socket, change);
        await flushMicrotasks();
        expect(writes).toBe(1);
        if (scenario === 'before ack') {
          expect(socket.sent).toHaveLength(1);
          finish(socket, 'planning_failed');
          writeGate.resolve();
        } else {
          writeGate.resolve();
          await flushMicrotasks();
          expect(input(socket, 1)).toMatchObject({
            type: 'ui_applied',
            changeId,
            status: 'applied',
            actionOutcomes: [{ ok: true }],
          });
          if (scenario === 'foreign run')
            finish(socket, 'planning_failed', RunId('other'));
          else {
            await clock.tickAsync(99);
            expect(ticket.store.state.status).toBe('processing');
            await clock.tickAsync(1);
          }
        }
        expect((await ticket.result).status).toBe('unknown');
        finish(socket, 'planning_failed');
        emit(socket, change);
        await expect(
          client.processIntent('fresh explicit attempt'),
        ).rejects.toThrow();
        expect(socket.sent).toHaveLength(scenario === 'before ack' ? 1 : 2);
        expect(writes).toBe(1);
      } finally {
        writeGate.resolve();
        clock.uninstall();
      }
    },
  );

  for (const failure of [
    'disconnect',
    'early-finish',
    'wrong-run',
    'wrong-request',
    'malformed',
    'timeout',
  ] as const) {
    test(`${failure} cannot apply late writes or reuse the uncertain connector`, async () => {
      const clock = FakeTimers.install();
      try {
        const { client, connector, socket } = await setup(100);
        const write = mock(() => ok(undefined));
        client.commandProcessor.registerRunner(InstanceId('entry'), {
          create: write,
        });
        const ticket = client.enqueueIntent('write');
        await flushMicrotasks();
        const request = accept(socket);
        const change = {
          type: 'ui_change' as const,
          version: AGENT_WIRE_VERSION,
          runId,
          changeId,
          response: createMockResponse(request.inputId, 'entry', 'create'),
        };
        if (failure === 'disconnect') socket.emitClose(1000);
        if (failure === 'early-finish') finish(socket);
        if (failure === 'wrong-run')
          emit(socket, { ...change, runId: RunId('wrong') });
        if (failure === 'wrong-request')
          emit(socket, {
            ...change,
            response: { ...change.response, requestId: MessageId('wrong') },
          });
        if (failure === 'malformed')
          socket.emitJson({
            type: 'engine.agent.event',
            sessionId,
            event: { type: 'ui_change', version: 1 },
          });
        if (failure === 'timeout') await clock.tickAsync(100);
        await ticket.result;
        emit(socket, change);
        await flushMicrotasks();
        const diagnostic = {
          disconnect: /WebSocket closed/,
          'early-finish': /Unexpected native agent finished/,
          'wrong-run': /Unexpected native agent ui_change/,
          'wrong-request': /Unexpected native agent ui_change/,
          malformed: /decodeServerEnvelope: invalid envelope/,
          timeout: /Native agent planning timed out/,
        }[failure];
        await expect(connector.connect(sessionId)).rejects.toThrow(diagnostic);
        await expect(
          connector.process({ ...buildEnvelope(MessageId()), sessionId }),
        ).rejects.toThrow(diagnostic);
        expect(write).not.toHaveBeenCalled();
        expect(socket.sent).toHaveLength(1);
        await client.dispose();
      } finally {
        clock.uninstall();
      }
    });
  }

  test('the server deadline during a slow Action makes its late success unknown and never replays it', async () => {
    const { client, connector, socket } = await setup();
    let complete = () => {};
    let writes = 0;
    const pending = new Promise<void>((resolve) => {
      complete = resolve;
    });
    client.commandProcessor.registerRunner(InstanceId('entry'), {
      create: async () => {
        await pending;
        writes++;
        return ok(undefined);
      },
    });
    const ticket = client.enqueueIntent('slow write');
    await flushMicrotasks();
    const request = accept(socket);
    emit(socket, {
      type: 'ui_change',
      version: AGENT_WIRE_VERSION,
      runId,
      changeId,
      response: createMockResponse(request.inputId, 'entry', 'create'),
    });
    await flushMicrotasks();
    finish(socket, 'ui_ack_timeout');
    complete();
    expect((await ticket.result).status).toBe('unknown');
    await expect(connector.connect(sessionId)).rejects.toThrow();
    expect(writes).toBe(1);
    expect(socket.sent).toHaveLength(1);
  });

  test('a superseded socket cannot satisfy an active request on the replacement connection', async () => {
    const connector = new WebSocketConnector({
      url: 'ws://test',
      protocol: 'agent',
    });
    const old = await connectAndOpen(connector, sessionId);
    await connector.disconnect();
    const socket = await connectAndOpen(connector, sessionId);
    const envelope = { ...buildEnvelope(MessageId()), sessionId };
    const pending = connector.process(envelope);
    let settled = false;
    void pending.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    emit(old, {
      type: 'accepted',
      version: AGENT_WIRE_VERSION,
      inputId: envelope.id,
      runId,
      disposition: 'ui_only',
      ack: 'stale',
    });
    emit(old, {
      type: 'ui_change',
      version: AGENT_WIRE_VERSION,
      runId,
      changeId,
      response: createMockResponse(envelope.id, 'entry', 'create'),
    });
    await flushMicrotasks();
    expect(settled).toBe(false);
    accept(socket);
    emit(old, planningError);
    finish(old, planningError.code);
    await flushMicrotasks();
    expect(settled).toBe(false);
    expect(socket.sent).toHaveLength(1);
    await connector.disconnect();
    await expect(pending).rejects.toThrow();
  });
});
