import {
  Orchestrator,
  type AgentMessageSubmission,
} from '@maelstrom-co/client';
import { createTestConnector } from '@maelstrom-co/client/_testing';
import { createEngine } from '@maelstrom-co/engine';
import {
  type AgentEvent,
  type AgentInput,
  ActionName,
  defineVessel,
  err,
  InstanceId,
  MessageId,
  ok,
  SessionId,
  TilingResponseSchema,
  ToolCallId,
} from '@maelstrom-co/protocol';
import {
  type RealtimeAdapterEvent,
  type RealtimeProviderAdapter,
  RealtimeSession,
  type ToolResult,
} from '@maelstrom-co/realtime';
import { expect, test, vi } from 'vitest';

import { sendShopInput } from '../shop/send-shop-input';

const sessionId = SessionId('shop-voice-settlement');
const counterId = InstanceId('counter');
const unconfirmed =
  'The application result could not be confirmed. Do not retry automatically.';
const counter = defineVessel({
  id: 'counter',
  name: 'Counter',
  description: 'A local counter for the voice settlement fixture.',
  defaultVariant: 'ready',
  variants: {
    ready: {
      description: 'Counter is ready.',
      props: {},
      minSize: { width: 1, height: 1 },
      actions: [
        { name: 'count', description: 'Increment the counter.' },
        { name: 'check', description: 'Check the counter.' },
      ],
    },
  },
});
const plan = TilingResponseSchema.parse({
  type: 'plan',
  userMessage: 'The result is ready.',
  rationale: 'Show the counter.',
  layout: {
    tree: ['ID:counter'],
    instances: [
      { instanceId: counterId, vesselId: 'counter', variant: 'ready' },
    ],
  },
  executionPlan: [],
});
const rejectsLegacy = () => {
  throw new Error('Native voice tried legacy intent admission');
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

test.each(['ui_apply_unknown', 'ui_ack_timeout', 'planning_failed'] as const)(
  'the real native voice chain reports %s for the originating provider call and handles the next utterance',
  async (code) => {
    const firstIntent = 'Count one item';
    const nextIntent = 'Show the count';
    const firstCall = ToolCallId('voice-count');
    const nextCall = ToolCallId('voice-show');
    const planned: string[] = [];
    const events: AgentEvent[] = [];
    const inputs: AgentInput[] = [];
    const sends: Promise<void>[] = [];
    const submissions: AgentMessageSubmission[] = [];
    const results = new Map([
      [firstCall, deferred<ToolResult>()],
      [nextCall, deferred<ToolResult>()],
    ]);
    const delivered: ToolCallId[] = [];
    const firstAck = deferred<Extract<AgentInput, { type: 'ui_applied' }>>();
    const plannedDeadline = 101;
    let expireAck: (() => void) | undefined;
    const connection = createEngine({
      retry: false,
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      planner: async ({ request }) => {
        const reason = request.context.updateReasons[0];
        if (reason?.type !== 'user_intent' || reason.id === undefined)
          throw new Error('Missing voice goal');
        planned.push(reason.intent);
        if (reason.intent === nextIntent)
          return ok({
            ...plan,
            executionPlan: [
              { instanceId: counterId, action: ActionName('check') },
            ],
          });
        return ok({
          type: 'needs_clarification',
          question: 'Which item?',
          verdicts: [{ id: reason.id, status: 'failed' }],
          ...(code === 'planning_failed'
            ? {}
            : {
                layout: plan.layout,
                executionPlan: [
                  { instanceId: counterId, action: ActionName('count') },
                  { instanceId: counterId, action: ActionName('check') },
                ],
              }),
        });
      },
    }).openConnection({
      sessionId,
      user: null,
      acknowledgementTimeoutMs: plannedDeadline,
      scheduleTimeout(callback, delay) {
        if (delay !== plannedDeadline) return () => {};
        expireAck = callback;
        return () => {
          expireAck = undefined;
        };
      },
    });
    const connector = createTestConnector({
      process: vi.fn(rejectsLegacy),
      onEvent: (receive) =>
        connection.subscribe((event) => {
          events.push(event);
          receive(event);
        }),
      async sendInput(input) {
        inputs.push(input);
        if (
          input.type === 'ui_applied' &&
          inputs.filter(({ type }) => type === 'ui_applied').length === 1
        ) {
          firstAck.resolve(input);
          if (code === 'ui_ack_timeout') return;
        }
        sends.push(connection.send(input));
      },
    });
    let push:
      | ((response: import('@maelstrom-co/protocol').MaelstromResponse) => void)
      | undefined;
    const client = new Orchestrator(
      Object.assign(connector, {
        onPushMessage(handler: NonNullable<typeof push>) {
          push = handler;
          return () => {
            push = undefined;
          };
        },
      }),
      {
        sessionId,
        vessels: [counter],
      },
    );
    let count = 0;
    const checks: number[] = [];
    client.commandProcessor.registerRunner(counterId, {
      count: () => ok(++count),
      check: () => {
        checks.push(count);
        return code === 'ui_apply_unknown' && checks.length === 1
          ? err(new Error('Fixture check failed'))
          : ok(count);
      },
    });
    let onProviderEvent: ((event: RealtimeAdapterEvent) => void) | undefined;
    const adapter: RealtimeProviderAdapter = {
      observations: { subscribe: () => () => {} },
      connect: async () => {},
      disconnect: async () => {},
      getAudioStreams: () => ({}),
      injectGrounding: () => {},
      on(handler) {
        onProviderEvent = handler;
        return () => {
          onProviderEvent = undefined;
        };
      },
      async sendToolResult(callId, result) {
        delivered.push(callId);
        results.get(callId)?.resolve(result);
      },
    };
    const legacyScope = vi.fn(rejectsLegacy);
    const legacySubmit = vi.fn(rejectsLegacy);
    const voice = new RealtimeSession({
      sessionId,
      adapter,
      summarize: (snapshot) =>
        snapshot.instances.length
          ? 'The counter is visible.'
          : 'The chart is empty.',
      instance: {
        async sendAgentMessage(text) {
          const submission = sendShopInput(
            client.sendMessage.bind(client),
            text,
            'voice',
          );
          submissions.push(submission);
          const run = await submission.result;
          if (text === nextIntent) {
            if (!push) throw new Error('Missing push subscription');
            push({
              type: 'maelstrom_response',
              requestId: MessageId(),
              layout: { type: 'tiling', tree: [], instances: [] },
              rationale: 'Clear the Chart after the Agent Run.',
              executionPlan: [],
            });
            await client.commandProcessor.waitForIdle();
            expect(client.getStructuralSnapshot().instances).toEqual([]);
          }
          return run;
        },
        createIntentScope: legacyScope,
        submitIntent: legacySubmit,
        waitForIdle: rejectsLegacy,
        getStructuralSnapshot: () => client.getStructuralSnapshot(),
        getCapabilitySnapshot: () => client.getCapabilitySnapshot(),
        onSettled: (handler) => client.onSettled(handler),
        addAssistantMessageAcknowledged: (args) =>
          client.addAssistantMessageAcknowledged(args),
        observeEngineConnection(handler) {
          handler(true);
          return () => {};
        },
      },
    });

    function call(callId: ToolCallId, intent: string) {
      onProviderEvent?.({
        type: 'tool_call',
        callId,
        name: 'submit_intent',
        argumentsJson: JSON.stringify({ intent }),
      });
      return results.get(callId)?.promise;
    }

    try {
      await client.connect();
      await voice.connect();
      const firstResult = call(firstCall, firstIntent);
      let queuedResult: Promise<ToolResult> | undefined;
      if (code !== 'planning_failed') {
        const ack = await firstAck.promise;
        const change = events.find((event) => event.type === 'ui_change');
        expect(ack).toMatchObject({
          changeId: change?.changeId,
          status: code === 'ui_apply_unknown' ? 'unknown' : 'applied',
          actionOutcomes: [{ ok: true }, { ok: code === 'ui_ack_timeout' }],
        });
        expect(count).toBe(1);
        if (code === 'ui_ack_timeout') {
          expect(delivered).toEqual([]);
          queuedResult = call(nextCall, nextIntent);
          expect(client.agent.runs.state.run).toMatchObject({
            inputId: submissions[1].inputId,
            status: 'working',
          });
          expect(planned).toEqual([firstIntent]);
          if (!expireAck)
            throw new Error('Missing Engine acknowledgment deadline');
          expireAck();
        }
      }
      expect(await firstResult).toEqual({
        ok: false,
        summary:
          code === 'planning_failed' ? 'The UI request failed.' : unconfirmed,
      });
      const firstRun = await submissions[0].result;
      expect(firstRun).toMatchObject({ status: 'failed', error: { code } });
      expect(firstRun.inputId).toBe(submissions[0].inputId);
      expect(
        events.filter(
          (event) =>
            event.type === 'accepted' && event.inputId === firstRun.inputId,
        ),
      ).toMatchObject([{ inputId: firstRun.inputId, runId: firstRun.runId }]);
      const firstTerminals = events.filter(
        (event) => event.type === 'finished' && event.runId === firstRun.runId,
      );
      expect(firstTerminals).toMatchObject([
        { runId: firstRun.runId, reason: 'error', code },
      ]);
      expect(firstTerminals[0]).not.toHaveProperty('reply');
      expect(
        events.filter(
          (event) => event.type === 'message' && event.runId === firstRun.runId,
        ),
      ).toEqual([]);
      const firstChanges = events.filter(
        (event) => event.type === 'ui_change' && event.runId === firstRun.runId,
      );
      if (code === 'planning_failed') expect(firstChanges).toEqual([]);
      else
        expect(firstChanges).toMatchObject([
          {
            runId: firstRun.runId,
            changeId: (await firstAck.promise).changeId,
          },
        ]);
      expect(
        voice.memory.getSnapshot().outcomes.find(({ id }) => id === firstCall),
      ).toEqual({
        id: firstCall,
        intent: firstIntent,
        status: code === 'planning_failed' ? 'failed' : 'unknown',
        summary:
          code === 'planning_failed' ? 'The UI request failed.' : unconfirmed,
      });

      expect(await (queuedResult ?? call(nextCall, nextIntent))).toEqual({
        ok: true,
        summary: 'The counter is visible.',
        userMessage: plan.userMessage,
      });
      const nextRun = await submissions[1].result;
      expect(nextRun).toMatchObject({
        status: 'finished',
        reply: plan.userMessage,
        outcome: { settledScreen: { instances: [{ instanceId: counterId }] } },
      });
      expect(client.agent.runs.state.run).toMatchObject({
        inputId: nextRun.inputId,
        outcome: { settledScreen: { instances: [{ instanceId: counterId }] } },
      });
      expect(client.getStructuralSnapshot().instances).toEqual([]);
      expect(nextRun.runId).not.toBe(firstRun.runId);
      expect(nextRun.inputId).not.toBe(firstRun.inputId);
      expect(inputs.filter(({ type }) => type === 'utterance')).toMatchObject([
        { inputId: firstRun.inputId, text: firstIntent, source: 'voice' },
        { inputId: nextRun.inputId, text: nextIntent, source: 'voice' },
      ]);
      expect(planned).toEqual([firstIntent, nextIntent]);
      const lastChange = events
        .filter((event) => event.type === 'ui_change')
        .at(-1);
      expect(lastChange).toMatchObject({ runId: nextRun.runId });
      expect(
        inputs.filter(({ type }) => type === 'ui_applied').at(-1),
      ).toMatchObject({
        changeId: lastChange?.changeId,
        status: 'applied',
      });
      expect(count).toBe(code === 'planning_failed' ? 0 : 1);
      expect(checks).toEqual(code === 'planning_failed' ? [0] : [1, 1]);
      expect(delivered).toEqual([firstCall, nextCall]);
      expect(voice.memory.getSnapshot().outcomes).toMatchObject([
        {
          id: firstCall,
          status: code === 'planning_failed' ? 'failed' : 'unknown',
        },
        { id: nextCall, status: 'completed' },
      ]);
      expect(connector.process).not.toHaveBeenCalled();
      expect(legacyScope).not.toHaveBeenCalled();
      expect(legacySubmit).not.toHaveBeenCalled();
    } finally {
      await voice.dispose();
      await client.dispose();
      connection.close();
      await Promise.all(sends);
    }
  },
);

test.each(['summary unavailable', 'confirmed no-op'] as const)(
  'typed clarification and voice share native admission through %s',
  async (mode) => {
    const typed = 'Open the counter';
    const spoken = 'Show the counter';
    const callId = ToolCallId('voice-followup');
    const inputs: AgentInput[] = [];
    const events: AgentEvent[] = [];
    const sends: Promise<void>[] = [];
    const opens = vi.fn(() => ok(undefined));
    const check = vi.fn(() => ok(undefined));
    const connection = createEngine({
      retry: false,
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      planner: async ({ request }) => {
        const [reason] = request.context.updateReasons;
        if (reason?.type === 'user_intent' && reason.intent === typed) {
          return ok({
            type: 'needs_clarification',
            question: 'Which counter?',
            layout: plan.layout,
            executionPlan: [
              { instanceId: counterId, action: ActionName('count') },
            ],
          });
        }
        return ok({
          ...plan,
          executionPlan:
            mode === 'confirmed no-op'
              ? []
              : [{ instanceId: counterId, action: ActionName('check') }],
        });
      },
    }).openConnection({ sessionId, user: null });
    const connector = createTestConnector({
      process: vi.fn(rejectsLegacy),
      onEvent: (receive) =>
        connection.subscribe((event) => {
          events.push(event);
          receive(event);
        }),
      async sendInput(input) {
        inputs.push(input);
        sends.push(connection.send(input));
      },
    });
    const client = new Orchestrator(connector, {
      sessionId,
      vessels: [counter],
    });
    client.commandProcessor.registerRunner(counterId, { count: opens, check });
    const submit = client.sendMessage.bind(client);
    const delivered = deferred<ToolResult>();
    let onEvent: ((event: RealtimeAdapterEvent) => void) | undefined;
    const summarize = vi.fn(() => {
      throw new Error('Fixture summary unavailable');
    });
    const liveScreen = vi.fn(() => client.getStructuralSnapshot());
    const voice = new RealtimeSession({
      sessionId,
      adapter: {
        observations: { subscribe: () => () => {} },
        connect: async () => {},
        disconnect: async () => {},
        getAudioStreams: () => ({}),
        injectGrounding: () => {},
        on(handler) {
          onEvent = handler;
          return () => {
            onEvent = undefined;
          };
        },
        async sendToolResult(id, result) {
          expect(id).toBe(callId);
          delivered.resolve(result);
        },
      },
      summarize,
      instance: {
        sendAgentMessage: (text) => sendShopInput(submit, text, 'voice').result,
        submitIntent: rejectsLegacy,
        waitForIdle: rejectsLegacy,
        getStructuralSnapshot: liveScreen,
        getCapabilitySnapshot: () => client.getCapabilitySnapshot(),
        onSettled: () => () => {},
        addAssistantMessageAcknowledged: (args) =>
          client.addAssistantMessageAcknowledged(args),
        observeEngineConnection(handler) {
          handler(true);
          return () => {};
        },
      },
    });
    try {
      await client.connect();
      await voice.connect();
      const typedRun = await sendShopInput(submit, typed, 'text').result;
      expect(typedRun).toMatchObject({
        status: 'finished',
        reply: 'Which counter?',
        outcome: {
          uiSettlement: { goals: [], application: { status: 'applied' } },
        },
      });
      expect(opens).toHaveBeenCalledTimes(1);
      liveScreen.mockClear();
      summarize.mockClear();
      onEvent?.({
        type: 'tool_call',
        callId,
        name: 'submit_intent',
        argumentsJson: JSON.stringify({ intent: spoken }),
      });
      expect(await delivered.promise).toEqual({
        ok: true,
        userMessage: plan.userMessage,
        ...(mode === 'summary unavailable'
          ? {
              summary:
                'The change completed, but its UI summary is unavailable.',
            }
          : {}),
      });
      expect(voice.memory.getSnapshot().outcomes).toMatchObject([
        { id: callId, status: 'completed' },
      ]);
      expect(liveScreen).not.toHaveBeenCalled();
      expect(summarize).toHaveBeenCalledTimes(
        mode === 'confirmed no-op' ? 0 : 1,
      );
      expect(check).toHaveBeenCalledTimes(mode === 'confirmed no-op' ? 0 : 1);
      expect(inputs.filter(({ type }) => type === 'utterance')).toMatchObject([
        { text: typed, source: 'text' },
        { text: spoken, source: 'voice' },
      ]);
      expect(inputs.filter(({ type }) => type === 'ui_applied')).toHaveLength(
        mode === 'confirmed no-op' ? 1 : 2,
      );
      expect(
        events.filter(({ type }) => type === 'finished').at(-1),
      ).toMatchObject({
        uiSettlement: {
          goals: [],
          continuation: 'safe',
          application: {
            status: mode === 'confirmed no-op' ? 'not_dispatched' : 'applied',
          },
        },
      });
      expect(connector.process).not.toHaveBeenCalled();
    } finally {
      await voice.dispose();
      await client.dispose();
      connection.close();
      await Promise.all(sends);
    }
  },
);
