import { expect, test } from 'bun:test';

import {
  Orchestrator,
  RequestInFlightError,
  WebSocketConnector,
  WireEngineError,
} from '@maelstrom-co/client';
import {
  cancellationError,
  type ClarifyingPlanner,
  createEngine,
  type PlanningInput,
  providerError,
  type ReplylessCandidate,
} from '@maelstrom-co/engine';
import {
  type AgentEvent,
  AgentEventMessage,
  type AgentInputMessage,
  type ChartRequestMessage,
  decodeClientEnvelope,
  decodeServerEnvelope,
  type DiagnosticEvent,
  encodeEnvelope,
  err,
  HistoryResponseMessage,
  InstanceId,
  ok,
  SessionId,
  tilingLeafToken,
  type UpdateReason,
} from '@maelstrom-co/protocol';

import { candidate, notes } from './planner.js';

const sessionId = SessionId('native-exchange');
const notesId = InstanceId('notes-1');
const namedReasons = [
  { type: 'user_intent', id: 'native-1', intent: 'Show the calendar' },
  { type: 'user_intent', id: 'second', intent: 'Show the agenda' },
] as const satisfies readonly UpdateReason[];
const logger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
};

type Finished = Extract<AgentEvent, { type: 'finished' }>;
const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

async function withNativeExchange(
  planner: ClarifyingPlanner,
  exercise: (fixture: {
    client: Orchestrator;
    requests: () => Extract<
      AgentInputMessage['input'],
      { type: 'chart_request' }
    >[];
    acks: () => Extract<AgentInputMessage['input'], { type: 'ui_applied' }>[];
    frames: AgentEventMessage[];
    diagnostics: DiagnosticEvent[];
    heldTerminal: Promise<Finished>;
    firstAcknowledgment: Promise<void>;
    releaseTerminal: () => Promise<void>;
    expireAcknowledgment: () => void;
  }) => Promise<void>,
  namedIntent?: string,
  fault: 'none' | 'timeout' | 'refuse_layout' = 'none',
) {
  const dropAcknowledgment = fault === 'timeout';
  const engine = createEngine({ logger, retry: false, planner });
  const acknowledgmentBudget = 5401;
  let expire: (() => void) | undefined;
  const connection = engine.openConnection({
    sessionId,
    user: null,
    ...(dropAcknowledgment
      ? {
          acknowledgementTimeoutMs: acknowledgmentBudget,
          scheduleTimeout(callback, delay) {
            if (delay === acknowledgmentBudget) {
              expire = callback;
              return () => {
                expire = undefined;
              };
            }
            const timer = setTimeout(callback, delay);
            return () => clearTimeout(timer);
          },
        }
      : {}),
  });
  const inputs: AgentInputMessage['input'][] = [];
  const frames: AgentEventMessage[] = [];
  const diagnostics: DiagnosticEvent[] = [];
  const sends: Promise<void>[] = [];
  const failures: unknown[] = [];
  const stopDiagnostics = engine.observeDiagnostics?.((event) =>
    diagnostics.push(event),
  );
  const held = Promise.withResolvers<Finished>();
  const acknowledged = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  let terminalDelivery: Promise<void> | undefined;
  let socket: BridgeSocket | undefined;

  class BridgeSocket extends EventTarget {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSED = 3;
    readyState = BridgeSocket.CONNECTING;
    onmessage?: (message: { data: string }) => void;

    constructor() {
      super();
      socket = this;
      queueMicrotask(() => {
        if (this.readyState !== BridgeSocket.CONNECTING) return;
        this.readyState = BridgeSocket.OPEN;
        this.dispatchEvent(new Event('open'));
      });
    }

    send(data: string) {
      const decoded = decodeClientEnvelope(data);
      if (!decoded.ok) throw decoded.error;
      const envelope = decoded.value;
      if (
        envelope.type === 'client.history.get' &&
        envelope.sessionId === sessionId
      ) {
        sends.push(
          connection.getHistory().then((entries) => {
            this.onmessage?.({
              data: encodeEnvelope(
                HistoryResponseMessage({ requestId: envelope.id, entries }),
              ),
            });
          }),
        );
        return;
      }
      if (
        envelope.type !== 'client.agent.input' ||
        envelope.sessionId !== sessionId
      )
        throw new Error('Unexpected client frame on native fixture');
      if (
        envelope.input.type === 'chart_request' &&
        envelope.input.inputId !== envelope.id
      )
        throw new Error('Native request identity changed on the wire');
      inputs.push(envelope.input);
      if (envelope.input.type === 'ui_applied') {
        acknowledged.resolve();
        if (dropAcknowledgment) return;
      }
      // The chart request waits for the ack; forward every send independently.
      sends.push(
        Promise.resolve()
          .then(() => connection.send(envelope.input))
          .catch((error: unknown) => {
            failures.push(error);
          }),
      );
    }

    close() {
      this.readyState = BridgeSocket.CLOSED;
    }
  }

  const unsubscribe = connection.subscribe((event) => {
    let delivered = event;
    if (
      fault === 'refuse_layout' &&
      event.type === 'ui_change' &&
      event.response.layout.type === 'tiling'
    ) {
      const leaf = tilingLeafToken(notesId);
      delivered = {
        ...event,
        response: {
          ...event.response,
          layout: { ...event.response.layout, tree: ['V', leaf, leaf] },
        },
      };
    }
    const data = encodeEnvelope(
      AgentEventMessage({ sessionId, event: delivered }),
    );
    const deliver = () => socket?.onmessage?.({ data });
    if (event.type === 'finished' && !terminalDelivery) {
      terminalDelivery = gate.promise.then(deliver);
      held.resolve(event);
    } else deliver();
  });

  class Connector extends WebSocketConnector {
    override process(message: ChartRequestMessage) {
      const { updateReasons } = message.request.context;
      if (
        namedIntent === undefined ||
        !updateReasons.some(
          (reason) =>
            reason.type === 'user_intent' && reason.intent === namedIntent,
        )
      )
        return super.process(message);
      return super.process({
        ...message,
        request: {
          ...message.request,
          skipReply: true,
          context: { ...message.request.context, updateReasons: namedReasons },
        },
      });
    }
  }

  const connector = new Connector({
    url: 'ws://test',
    protocol: 'agent',
    onFrame(data, _send, receivingSession) {
      const decoded = decodeServerEnvelope(data);
      if (!decoded.ok) failures.push(decoded.error);
      else if (decoded.value.type === 'engine.history.response') return false;
      else if (
        decoded.value.type !== 'engine.agent.event' ||
        decoded.value.sessionId !== receivingSession
      )
        failures.push(new Error('Unexpected server frame on native fixture'));
      else frames.push(decoded.value);
      return false;
    },
  });
  const client = new Orchestrator(connector, { sessionId, vessels: [notes] });
  const webSocket = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket');
  Object.defineProperty(globalThis, 'WebSocket', {
    ...webSocket,
    value: BridgeSocket,
  });
  try {
    await client.connect();
    await exercise({
      client,
      requests: () => inputs.filter((input) => input.type === 'chart_request'),
      acks: () => inputs.filter((input) => input.type === 'ui_applied'),
      frames,
      diagnostics,
      heldTerminal: held.promise,
      firstAcknowledgment: acknowledged.promise,
      async releaseTerminal() {
        gate.resolve();
        await terminalDelivery;
      },
      expireAcknowledgment() {
        if (!expire)
          throw new Error('Engine acknowledgment deadline was not scheduled');
        expire();
      },
    });
  } finally {
    try {
      gate.resolve();
      try {
        await terminalDelivery;
      } finally {
        await client.dispose();
      }
    } finally {
      unsubscribe();
      stopDiagnostics?.();
      connection.close();
      await Promise.all(sends);
      if (webSocket) Object.defineProperty(globalThis, 'WebSocket', webSocket);
      else Reflect.deleteProperty(globalThis, 'WebSocket');
    }
  }
  expect(failures).toEqual([]);
}

const readIntent = ({ request }: PlanningInput) =>
  request.context.updateReasons.find((reason) => reason.type === 'user_intent')
    ?.intent;

test.each([
  ['immediate', providerError('Planner fixture refused', undefined)],
  ['queued', providerError('Planner fixture refused', undefined)],
  ['immediate', cancellationError('Planner fixture cancelled', undefined)],
  ['queued', cancellationError('Planner fixture cancelled', undefined)],
] as const)(
  'a real planning refusal settles only its own %s request after the terminal (%p)',
  async (api, planningError) => {
    const planned: PlanningInput[] = [];
    const first = 'Create a note';
    const follower = 'Show the note list';
    await withNativeExchange(
      async (plan) => {
        planned.push(plan);
        return readIntent(plan) === first
          ? err(planningError)
          : ok({ ...candidate(), executionPlan: [] });
      },
      async ({
        client,
        requests,
        acks,
        frames,
        heldTerminal,
        releaseTerminal,
      }) => {
        let writes = 0;
        client.commandProcessor.registerRunner(notesId, {
          create: () => ok(++writes),
        });
        let outcome;
        const result = (
          api === 'immediate'
            ? client.processIntent(first).catch((error: unknown) => error)
            : client.enqueueIntent(first).result
        ).then((value) => {
          outcome = value;
          return value;
        });

        const terminal = await heldTerminal;
        await nextTurn();
        const [request] = requests();
        const events = frames.map(({ event }) => event);
        const accepted = events.find((event) => event.type === 'accepted');
        const refusal = events.find((event) => event.type === 'error');
        expect(
          events
            .filter(({ type }) => type !== 'history')
            .map(({ type }) => type),
        ).toEqual(['placeholder', 'accepted', 'error']);
        expect(accepted).toMatchObject({
          inputId: request.inputId,
          disposition: 'ui_only',
          runId: terminal.runId,
        });
        expect(refusal).toMatchObject({
          code: planningError._tag,
          runId: terminal.runId,
          inputId: request.inputId,
        });
        expect(refusal).not.toHaveProperty('changeId');
        expect(terminal).toMatchObject({
          ok: false,
          reason: 'error',
          code: planningError._tag,
        });
        expect(requests()).toHaveLength(1);
        expect(acks()).toEqual([]);
        expect(writes).toBe(0);
        expect(outcome).toBeUndefined();
        await expect(
          client.processIntent('Premature submission'),
        ).rejects.toBeInstanceOf(RequestInFlightError);
        expect(requests()).toEqual([request]);
        const next = client.enqueueIntent(follower);
        client.chartManager.setDimensions({ columns: 17, rows: 9 });
        await nextTurn();
        expect(requests()).toEqual([request]);

        await releaseTerminal();
        const settled = await result;
        const failure = new WireEngineError(refusal!.error, planningError._tag);
        if (api === 'immediate') {
          expect(settled).toBeInstanceOf(WireEngineError);
          expect(settled).toMatchObject({
            message: failure.message,
            code: failure.code,
          });
        } else {
          expect(settled).toMatchObject({
            status: 'unknown',
            error: { message: failure.message, code: failure.code },
          });
        }
        expect(frames).toContainEqual(
          expect.objectContaining({ sessionId, event: terminal }),
        );
        expect((await next.result).status).toBe('applied');
        expect(requests()).toHaveLength(2);
        expect(requests()[1].inputId).not.toBe(request.inputId);
        expect(requests()[1].request.context.chartDimensions).toEqual({
          columns: 17,
          rows: 9,
        });
        expect(planned.map(readIntent)).toEqual([first, follower]);
        expect(acks()).toHaveLength(1);
        const followerAccepted = frames
          .map(({ event }) => event)
          .filter((event) => event.type === 'accepted')
          .find((event) => event.inputId === requests()[1].inputId);
        if (!followerAccepted?.runId) throw new Error('Missing follower run');
        expect(followerAccepted.runId).not.toBe(terminal.runId);
        expect(
          frames.filter(
            ({ event }) =>
              event.type === 'finished' &&
              event.runId === followerAccepted.runId,
          ),
        ).toMatchObject([{ event: { ok: true, reason: 'completed' } }]);
        expect(writes).toBe(0);
      },
    );
  },
);

test('an acknowledged write remains applied when a real native goal fails', async () => {
  const first = 'Handle two named goals';
  const follower = 'Show current notes';
  const planned: PlanningInput[] = [];
  const { userMessage: _reply, ...writePlan } = candidate();
  await withNativeExchange(
    async (plan) => {
      planned.push(plan);
      return plan.request.skipReply
        ? ok({
            ...writePlan,
            verdicts: [
              { id: 'native-1', status: 'failed' },
              { id: 'second', status: 'planned' },
            ],
          } satisfies ReplylessCandidate)
        : ok({ ...candidate(), executionPlan: [] });
    },
    async ({
      client,
      requests,
      acks,
      frames,
      diagnostics,
      heldTerminal,
      releaseTerminal,
    }) => {
      let writes = 0;
      client.commandProcessor.registerRunner(notesId, {
        create: () => {
          expect(
            client.commandProcessor.store.state.instances.has(notesId),
          ).toBe(true);
          return ok(++writes);
        },
      });
      const ticket = client.enqueueIntent(first);
      const terminal = await heldTerminal;
      const next = client.enqueueIntent(follower);
      await nextTurn();
      const [request] = requests();
      const events = frames.map(({ event }) => event);
      const accepted = events.find((event) => event.type === 'accepted');
      const change = events.find((event) => event.type === 'ui_change');
      expect(
        events.filter(({ type }) => type !== 'history').map(({ type }) => type),
      ).toEqual(['placeholder', 'accepted', 'ui_change']);
      expect(accepted).toMatchObject({
        inputId: request.inputId,
        runId: terminal.runId,
        disposition: 'ui_only',
      });
      expect(change).toMatchObject({
        runId: terminal.runId,
        response: { requestId: request.inputId },
      });
      expect(change?.response).not.toHaveProperty('verdicts');
      expect(change?.response).not.toHaveProperty('userMessage');
      expect(planned).toHaveLength(1);
      expect(planned[0]).toMatchObject({
        messageId: request.inputId,
        request: request.request,
      });
      expect(planned[0].request.context.updateReasons).toEqual(namedReasons);
      expect(acks()).toMatchObject([
        {
          changeId: change?.changeId,
          status: 'applied',
          actionOutcomes: [{ ok: true }],
          chart: {
            instances: [
              { instanceId: notesId, vesselId: 'notes', variant: 'list' },
            ],
            layout: change?.response.layout,
          },
        },
      ]);
      expect(terminal).toMatchObject({
        ok: false,
        reason: 'error',
        code: 'planning_failed',
      });
      expect(
        terminal.uiSettlement?.goals.map(({ verdict, status }) => ({
          id: verdict.id,
          verdict: verdict.status,
          status,
        })),
      ).toEqual([
        { id: 'native-1', verdict: 'failed', status: 'failed' },
        { id: 'second', verdict: 'planned', status: 'applied' },
      ]);
      expect(
        diagnostics
          .filter(
            (event) =>
              event.runId === terminal.runId &&
              event.kind === 'engine.agent.screen_change.settled',
          )
          .map(({ metadata }) => metadata),
      ).toMatchObject([
        { reasonId: 'native-1', status: 'failed' },
        { reasonId: 'second', status: 'applied', changeId: change?.changeId },
      ]);
      expect(requests()).toHaveLength(1);
      expect(ticket.store.state.status).toBe('processing');
      expect(writes).toBe(1);
      await releaseTerminal();
      expect(frames).toContainEqual(
        expect.objectContaining({ sessionId, event: terminal }),
      );

      expect((await ticket.result).status).toBe('applied');
      expect(
        client.requestOutcomes.store.state.outcomes[ticket.id],
      ).toMatchObject({
        status: 'applied',
        actions: [
          { instanceId: notesId, action: 'create', status: 'ran', value: 1 },
        ],
      });
      expect((await next.result).status).toBe('applied');
      expect(requests()).toHaveLength(2);
      expect(requests()[1].inputId).not.toBe(request.inputId);
      expect(requests()[1].request.instances).toEqual(
        acks()[0].chart.instances,
      );
      expect(requests()[1].request.layout).toEqual(acks()[0].chart.layout);
      expect(planned.map(readIntent)).toEqual([
        namedReasons[0].intent,
        follower,
      ]);
      expect(acks()).toHaveLength(2);
      expect(acks()[1].actionOutcomes).toEqual([]);
      expect(writes).toBe(1);
    },
    first,
  );
});

test.each(['empty', 'partial'] as const)(
  'real native settlement and history report only explicit verdicts: %s',
  async (kind) => {
    const intent = 'Process the named goals';
    const verdicts =
      kind === 'partial' ? [{ id: 'second', status: 'planned' as const }] : [];
    await withNativeExchange(
      async () => {
        const plan = candidate();
        return ok({ ...plan, verdicts });
      },
      async ({ client, requests, acks, heldTerminal, releaseTerminal }) => {
        let writes = 0;
        client.commandProcessor.registerRunner(notesId, {
          create: () => ok(++writes),
        });
        const ticket = client.enqueueIntent(intent);
        const terminal = await heldTerminal;
        const [request] = requests();
        const [ack] = acks();
        expect(terminal).toMatchObject({
          ok: true,
          uiSettlement: {
            inputId: request.inputId,
            goals: verdicts.map((verdict) => ({ verdict, status: 'applied' })),
            application: {
              status: 'applied',
              changeId: ack.changeId,
              acknowledgment: { id: ack.acknowledgmentId, actions: [true] },
            },
          },
        });
        await releaseTerminal();
        const result = await ticket.result;
        expect(result.status).toBe('applied');
        if (result.status !== 'applied')
          throw new Error('Expected applied ticket');
        expect(await result.response.agentResult).toEqual(terminal);
        const live = client.agent.history.state.entries.find(
          ({ id }) => id === request.inputId,
        );
        const [history] = await client.getHistory(sessionId);
        expect(history).toMatchObject({
          id: request.inputId,
          uiOutcome: { settlement: terminal.uiSettlement },
        });
        expect(live).toEqual(history);
        expect(writes).toBe(1);
        expect(requests()).toHaveLength(1);
        expect(acks()).toHaveLength(1);
      },
      intent,
    );
  },
);

test.each([
  { api: 'immediate', fault: 'none' },
  { api: 'queued', fault: 'none' },
  { api: 'queued', fault: 'timeout' },
  { api: 'queued', fault: 'refuse_layout' },
] as const)(
  'a real $api Chart submission and history expose both sibling decisions (fault: $fault)',
  async ({ api, fault }) => {
    const timeout = fault === 'timeout';
    const refused = fault === 'refuse_layout';
    const intent = 'Plan two goals';
    const question = {
      status: 'needs_clarification',
      question: 'Which calendar?',
      options: ['Work', 'Personal'],
    } as const;
    const verdicts: NonNullable<ReplylessCandidate['verdicts']> =
      fault !== 'none'
        ? [
            { id: 'native-1', status: 'planned' },
            { id: 'second', ...question },
          ]
        : [
            { id: 'native-1', ...question },
            { id: 'second', status: 'failed' },
          ];
    const expectedGoals = verdicts.map((verdict) => ({
      verdict,
      status:
        verdict.status === 'planned'
          ? timeout
            ? 'unknown'
            : 'failed'
          : verdict.status,
    }));
    const code = timeout
      ? 'ui_ack_timeout'
      : refused
        ? 'ui_apply_failed'
        : 'planning_failed';
    await withNativeExchange(
      async () => {
        const { userMessage: _reply, ...plan } = candidate();
        return ok({
          ...plan,
          executionPlan: fault === 'none' ? [] : plan.executionPlan,
          verdicts,
        });
      },
      async ({
        client,
        requests,
        acks,
        frames,
        heldTerminal,
        firstAcknowledgment,
        releaseTerminal,
        expireAcknowledgment,
      }) => {
        let writes = 0;
        client.commandProcessor.registerRunner(notesId, {
          create: () => ok(++writes),
        });
        const ticket =
          api === 'queued' ? client.enqueueIntent(intent) : undefined;
        const immediate =
          api === 'immediate' ? client.processIntent(intent) : undefined;
        const response = await immediate;
        if (timeout) {
          await firstAcknowledgment;
          expireAcknowledgment();
        }
        const terminal = await heldTerminal;
        const [request] = requests();
        const [ack] = acks();
        expect(terminal).toMatchObject({
          ok: false,
          code,
          uiSettlement: {
            inputId: request.inputId,
            application: {
              status: timeout ? 'unknown' : refused ? 'failed' : 'applied',
              changeId: ack.changeId,
            },
            continuation: timeout ? 'fenced' : 'safe',
            goals: expectedGoals,
          },
        });
        const dependent = timeout
          ? client.enqueueIntent('Use the result')
          : undefined;
        await nextTurn();
        expect(requests()).toHaveLength(1);
        expect(acks()).toHaveLength(1);
        expect(writes).toBe(timeout ? 1 : 0);
        expect(ticket?.store.state.status).toBe(
          api === 'queued' ? 'processing' : undefined,
        );
        await releaseTerminal();

        const result = await ticket?.result;
        if (timeout) {
          expect(result).toMatchObject({
            status: 'unknown',
            agentOutcome: terminal,
          });
          const fence = await client
            .processIntent('Explicit attempt on the same connection')
            .catch((error: unknown) => error);
          expect(fence).toBeInstanceOf(WireEngineError);
          expect(fence).toMatchObject({ code: 'ui_ack_timeout' });
          expect(fence).not.toHaveProperty('agentOutcome');
          expect(fence).not.toHaveProperty('cause');
          expect(dependent?.store.state.status).toBe('queued');
        } else if (refused) {
          expect(ack).toMatchObject({ status: 'failed', actionOutcomes: [] });
          expect(result?.status).toBe('failed');
          if (result?.status !== 'failed')
            throw new Error('Missing local Layout refusal');
          expect(result.error.message).toContain('more than once');
          expect(result.agentOutcome).toEqual(terminal);
        } else {
          if (ticket) expect(result?.status).toBe('applied');
          const applied =
            result?.status === 'applied' ? result.response : response;
          expect(await applied?.agentResult).toEqual(terminal);
        }
        const live = client.agent.history.state.entries.find(
          ({ id }) => id === request.inputId,
        );
        const history = await client.getHistory(sessionId);
        expect(history).toMatchObject([
          {
            id: request.inputId,
            uiOutcome: { settlement: terminal.uiSettlement, failure: { code } },
          },
        ]);
        expect(history[0]).not.toHaveProperty('assistantMessage');
        expect(live).toEqual(history[0]);
        expect(
          frames.filter(({ event }) => event.type === 'ui_change'),
        ).toHaveLength(1);
        expect(
          frames.filter(({ event }) => event.type === 'message'),
        ).toHaveLength(0);
        expect(requests()).toHaveLength(1);
        expect(acks()).toHaveLength(1);
        expect(writes).toBe(timeout ? 1 : 0);
      },
      intent,
      fault,
    );
  },
);
