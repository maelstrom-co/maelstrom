import { expect, test } from 'bun:test';

import {
  AGENT_WIRE_VERSION,
  type AgentEvent,
  AgentEventSchema,
  type AgentUtteranceInput,
  AssistantInjectionMessage,
  ChangeId,
  type ChartRequest,
  type DiagnosticEvent,
  MessageId,
  ok,
  SessionHistoryEntryArraySchema,
  SessionId,
} from '@maelstrom-co/protocol';
import { install } from '@sinonjs/fake-timers';

import { type ClarifyingPlanner, createEngine } from '../../index.js';
import {
  buildGridResponse,
  makeGridRequest,
  makeTilingRequest,
  silentLogger,
} from '../__test-helpers__/fixtures.js';
import type { Logger } from '../logger.js';
import { createFakeAgentRunTime } from './__test-helpers__/fake-agent-run-time.js';
import { type AgentConnection, createAgentConnection } from './connection.js';
import type { SessionPlanInput } from './session-planner.js';

const utterance = (): AgentUtteranceInput => ({
  type: 'utterance',
  version: AGENT_WIRE_VERSION,
  inputId: MessageId('input-1'),
  text: 'Keep my calendar visible',
  source: 'text',
  chart: makeTilingRequest(),
});

test('a UI-only reply waits for its own applied acknowledgement before claiming completion', async () => {
  const events: AgentEvent[] = [];
  let now = 10;
  const engine = createEngine({
    logger: silentLogger,
    retry: false,
    planner: async (input) => {
      expect(events.map((event) => event.type)).toEqual([
        'placeholder',
        'accepted',
        'history',
      ]);
      expect(input.request.context.updateReasons).toEqual([
        {
          type: 'user_intent',
          id: expect.any(String),
          intent: 'Keep my calendar visible',
        },
      ]);
      expect(input.request.skipReply).not.toBe(true);
      now = 20;
      return ok({
        type: 'plan',
        userMessage: 'Your calendar is visible.',
        rationale: 'Keep the requested Instance.',
        executionPlan: [],
        layout: { tree: [], instances: [] },
      });
    },
  });
  const connection = engine.openConnection({
    sessionId: SessionId('session-1'),
    user: { id: 'private-user' },
    token: 'private-token',
    capabilities: [],
    clock: () => now,
  });
  connection.subscribe((event) => {
    events.push(event);
  });
  let sent = false;
  const sending = connection.send(utterance()).then(() => {
    sent = true;
  });
  const change = await untilEvent(events, 'ui_change');
  expect(events.map((event) => event.type)).toEqual([
    'placeholder',
    'accepted',
    'history',
    'ui_change',
  ]);
  const accepted = events.find((event) => event.type === 'accepted');
  if (!accepted?.runId) throw new Error('Missing UI-only run');
  expect(accepted.disposition).toBe('ui_only');
  expect(change.runId).toBe(accepted.runId);
  expect(change.response.userMessage).toBe('Your calendar is visible.');
  await settle();
  expect(sent).toBe(false);
  now = 30;
  await connection.send({
    type: 'ui_applied',
    acknowledgmentId: MessageId(),
    status: 'applied',
    version: AGENT_WIRE_VERSION,
    changeId: change.changeId,
    chart: utterance().chart,
    actionOutcomes: [],
  });
  await sending;
  expect(events.some((event) => event.type === 'started')).toBe(false);
  expect(withoutHistoryEvents(events).slice(3)).toMatchObject([
    {
      type: 'message',
      version: AGENT_WIRE_VERSION,
      runId: accepted.runId,
      turnId: `${accepted.runId}:reply`,
      delta: 'Your calendar is visible.',
    },
    {
      type: 'finished',
      version: AGENT_WIRE_VERSION,
      runId: accepted.runId,
      ok: true,
      reason: 'completed',
      reply: 'Your calendar is visible.',
      uiSettlement: {
        inputId: 'input-1',
        application: { status: 'applied', changeId: change.changeId },
        continuation: 'safe',
      },
      metrics: {
        turns: 0,
        toolCalls: { requested: 0, admitted: 0 },
        elapsedMs: 20,
        inputTokens: 0,
        outputTokens: 0,
      },
    },
  ]);
  expect(
    events.every((event) => AgentEventSchema.safeParse(event).success),
  ).toBe(true);
  connection.close();
});

test('the placeholder reaches the browser before a slow Planner is called and never waits for it', async () => {
  const time = install({ toFake: ['setTimeout', 'clearTimeout'] });
  const events: AgentEvent[] = [];
  const plannerCalls: { at: number; seen: string[] }[] = [];
  const connection = createEngine({
    logger: silentLogger,
    retry: false,
    planner: async () => {
      plannerCalls.push({
        at: time.now,
        seen: events.map((event) => event.type),
      });
      await new Promise((resolve) => setTimeout(resolve, 5_000));
      return ok({
        type: 'plan',
        userMessage: 'Done.',
        rationale: '',
        executionPlan: [],
        layout: { tree: [], instances: [] },
      });
    },
  }).openConnection({
    sessionId: SessionId('slow-planner'),
    user: null,
    clock: () => time.now,
  });
  connection.subscribe((event) => {
    events.push(event);
  });
  try {
    let sent = false;
    const sending = connection.send(utterance()).then(() => {
      sent = true;
    });
    await time.tickAsync(0);
    expect(events.map((event) => event.type)).toEqual([
      'placeholder',
      'accepted',
      'history',
    ]);
    expect(plannerCalls).toEqual([
      { at: 0, seen: ['placeholder', 'accepted', 'history'] },
    ]);
    await time.tickAsync(4_999);
    expect(events.some((event) => event.type === 'ui_change')).toBe(false);
    expect(sent).toBe(false);
    await time.tickAsync(1);
    const change = events.at(-1);
    if (change?.type !== 'ui_change') throw new Error('Missing change');
    expect(sent).toBe(false);
    await connection.send({
      type: 'ui_applied',
      acknowledgmentId: MessageId(),
      status: 'applied',
      version: AGENT_WIRE_VERSION,
      changeId: change.changeId,
      chart: utterance().chart,
      actionOutcomes: [],
    });
    await sending;
    expect(sent).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: 'finished', ok: true });
  } finally {
    connection.close();
    time.uninstall();
  }
});

test('a repeated input never repeats its layout or spends another Planner call', async () => {
  const events: AgentEvent[] = [];
  let plans = 0;
  const engine = createEngine({
    logger: silentLogger,
    retry: false,
    planner: async () => {
      plans++;
      return ok({
        type: 'plan',
        userMessage: 'Done.',
        rationale: '',
        executionPlan: [],
        layout: { tree: [], instances: [] },
      });
    },
  });
  const connection = engine.openConnection({
    sessionId: SessionId('dedup'),
    user: null,
  });
  connection.subscribe((event) => {
    events.push(event);
  });
  const original = connection.send(utterance());
  await connection.send(utterance());
  const change = await untilEvent(events, 'ui_change');
  expect(events.map((event) => event.type)).toEqual([
    'placeholder',
    'accepted',
    'history',
    'ui_change',
  ]);
  await connection.send({
    type: 'ui_applied',
    acknowledgmentId: MessageId(),
    status: 'applied',
    version: AGENT_WIRE_VERSION,
    changeId: change.changeId,
    chart: utterance().chart,
    actionOutcomes: [],
  });
  await original;
  await connection.send(utterance());
  expect(plans).toBe(1);
  expect(events.filter((event) => event.type === 'finished')).toHaveLength(1);
  connection.close();
});

test('invalid input and an unknown acknowledgement report their correlation without invoking the Planner', async () => {
  const events: AgentEvent[] = [];
  const engine = createEngine({
    logger: silentLogger,
    retry: false,
    planner: async () => {
      throw new Error('The Planner must not receive invalid input');
    },
  });
  const connection = engine.openConnection({
    sessionId: SessionId('invalid'),
    user: null,
  });
  connection.subscribe((event) => {
    events.push(event);
  });
  await connection.send({
    type: 'unknown',
    version: AGENT_WIRE_VERSION,
    inputId: 'bad-input',
  });
  await connection.send({
    type: 'ui_applied',
    acknowledgmentId: MessageId(),
    status: 'applied',
    version: AGENT_WIRE_VERSION,
    changeId: 'unknown-change',
    chart: utterance().chart,
    actionOutcomes: [],
  });
  expect(events).toEqual([
    {
      type: 'error',
      version: AGENT_WIRE_VERSION,
      inputId: MessageId('bad-input'),
      code: 'invalid_input',
      error: 'Invalid Agent Session input.',
    },
    {
      type: 'error',
      version: AGENT_WIRE_VERSION,
      changeId: ChangeId('unknown-change'),
      code: 'unknown_change',
      error: 'Unknown UI change.',
    },
  ]);
  connection.close();
});

test('closing a connection aborts its Planner and never emits its late result', async () => {
  const events: AgentEvent[] = [];
  const gate = Promise.withResolvers<void>();
  let signal: AbortSignal | undefined;
  const engine = createEngine({
    logger: silentLogger,
    retry: false,
    planner: async (_input, context) => {
      signal = context.signal;
      await gate.promise;
      return ok({
        type: 'plan',
        userMessage: 'Late.',
        rationale: '',
        executionPlan: [],
        layout: { tree: [], instances: [] },
      });
    },
  });
  const connection = engine.openConnection({
    sessionId: SessionId('closed'),
    user: null,
  });
  connection.subscribe((event) => {
    events.push(event);
  });
  const sent = connection.send(utterance());
  await Promise.resolve();
  connection.close();
  connection.close();
  await sent;
  gate.resolve();
  await connection.send(utterance());
  expect(signal?.aborted).toBe(true);
  expect(events.map((event) => event.type)).toEqual([
    'placeholder',
    'accepted',
    'history',
  ]);
});

test('a UI-only clarification ships its partial change and replies with the question, finishing ok', async () => {
  const events: AgentEvent[] = [];
  const warnings: { message: string; data: unknown }[] = [];
  const logger: Logger = {
    ...silentLogger,
    warn: (message, data) => warnings.push({ message, data }),
  };
  const plannerInputs: SessionPlanInput[] = [];
  const connection = createAgentConnection(
    { sessionId: SessionId('clarification'), user: null, clock: () => 10 },
    {
      planner: async (input) => {
        plannerInputs.push(input);
        return ok({
          type: 'needs_clarification',
          question: 'Which calendar?',
          options: ['Work', 'Personal'],
          layout: { type: 'tiling', tree: [], instances: [] },
        });
      },
      diagnostics: { run: () => undefined, session: () => undefined },
      logger,
    },
  );
  connection.subscribe((event) => {
    events.push(event);
  });

  const sending = connection.send(utterance());
  const change = await untilEvent(events, 'ui_change');
  if (change.runId === null) throw new Error('Missing run');
  expect(plannerInputs.map((input) => input.owner)).toEqual([
    { runId: change.runId, inputId: MessageId('input-1') },
  ]);
  await connection.send({
    type: 'ui_applied',
    acknowledgmentId: MessageId(),
    status: 'applied',
    version: AGENT_WIRE_VERSION,
    changeId: change.changeId,
    chart: utterance().chart,
    actionOutcomes: [],
  });
  await sending;

  expect(events.map((event) => event.type)).toEqual([
    'placeholder',
    'accepted',
    'history',
    'ui_change',
    'history',
    'history',
    'message',
    'finished',
  ]);
  expect(events.at(-1)).toMatchObject({
    ok: true,
    reason: 'completed',
    reply: 'Which calendar?\nWork, Personal',
  });
  expect(warnings).toEqual([]);
  connection.close();
});

test('a UI-only clarification with nothing to show replies with the question and sends no change', async () => {
  const events: AgentEvent[] = [];
  const connection = createAgentConnection(
    { sessionId: SessionId('bare-clarification'), user: null },
    {
      planner: async () =>
        ok({ type: 'needs_clarification', question: 'Which calendar?' }),
      diagnostics: { run: () => undefined, session: () => undefined },
      logger: silentLogger,
    },
  );
  connection.subscribe((event) => {
    events.push(event);
  });
  await connection.send(utterance());
  expect(events.map((event) => event.type)).toEqual([
    'placeholder',
    'accepted',
    'history',
    'history',
    'message',
    'finished',
  ]);
  expect(events.at(-1)).toMatchObject({ ok: true, reply: 'Which calendar?' });
  connection.close();
});

test('a UI-only clarification from an Engine Planner ships its partial change and replies with the question', async () => {
  const events: AgentEvent[] = [];
  const chart = makeGridRequest();
  const { layout, executionPlan } = buildGridResponse({
    executionPlan: [{ instanceId: 'calendar-main', action: 'showWeek' }],
  });
  const connection = createEngine({
    logger: silentLogger,
    retry: false,
    planner: async (input) => {
      expect(input.request.skipReply).not.toBe(true);
      return ok({
        type: 'needs_clarification',
        question: 'Which calendar?',
        options: ['Work', 'Personal'],
        layout,
        executionPlan,
      });
    },
  }).openConnection({
    sessionId: SessionId('engine-clarification'),
    user: null,
  });
  connection.subscribe((event) => {
    events.push(event);
  });
  try {
    const sending = connection.send({ ...utterance(), chart });
    const change = await untilEvent(events, 'ui_change');
    await connection.send({
      type: 'ui_applied',
      acknowledgmentId: MessageId(),
      status: 'applied',
      version: AGENT_WIRE_VERSION,
      changeId: change.changeId,
      chart,
      actionOutcomes: [{ ok: true }],
    });
    await sending;
    expect(events.map((event) => event.type)).toEqual([
      'placeholder',
      'accepted',
      'history',
      'ui_change',
      'history',
      'history',
      'message',
      'finished',
    ]);
    expect(events.at(-1)).toMatchObject({
      ok: true,
      reason: 'completed',
      reply: 'Which calendar?\nWork, Personal',
    });
  } finally {
    connection.close();
  }
});

test('a UI-only clarification whose partial Action fails ends its run with ui_apply_unknown and no reply', async () => {
  const events: AgentEvent[] = [];
  const chart = makeGridRequest();
  const { layout, executionPlan } = buildGridResponse({
    executionPlan: [{ instanceId: 'calendar-main', action: 'showWeek' }],
  });
  const connection = createEngine({
    logger: silentLogger,
    retry: false,
    planner: async () =>
      ok({
        type: 'needs_clarification',
        question: 'Which week?',
        layout,
        executionPlan,
      }),
  }).openConnection({
    sessionId: SessionId('clarification-apply'),
    user: null,
  });
  connection.subscribe((event) => {
    events.push(event);
  });
  try {
    const sending = connection.send({ ...utterance(), chart });
    const change = await untilEvent(events, 'ui_change');
    await connection.send({
      type: 'ui_applied',
      acknowledgmentId: MessageId(),
      status: 'unknown',
      version: AGENT_WIRE_VERSION,
      changeId: change.changeId,
      chart,
      actionOutcomes: [{ ok: false, error: 'untrusted-error-content' }],
    });
    await sending;
    expect(events.at(-1)).toMatchObject({
      type: 'finished',
      runId: change.runId,
      ok: false,
      reason: 'error',
      code: 'ui_apply_unknown',
      error: 'The UI change has an unknown outcome.',
    });
    expect(events.at(-1)).not.toHaveProperty('reply');
    expect(events.some((event) => event.type === 'message')).toBe(false);
  } finally {
    connection.close();
  }
});

test('a UI-only clarification whose partial change is not acknowledged ends its run with ui_ack_timeout', async () => {
  const time = createFakeAgentRunTime();
  const events: AgentEvent[] = [];
  const chart = makeGridRequest();
  const { layout, executionPlan } = buildGridResponse({
    executionPlan: [{ instanceId: 'calendar-main', action: 'showWeek' }],
  });
  const connection = createEngine({
    logger: silentLogger,
    retry: false,
    planner: async () =>
      ok({
        type: 'needs_clarification',
        question: 'Which calendar?',
        layout,
        executionPlan,
      }),
  }).openConnection({
    sessionId: SessionId('clarification-timeout'),
    user: null,
    clock: time.clock.now,
    scheduleTimeout: time.clock.scheduleTimeout,
    acknowledgementTimeoutMs: 100,
  });
  connection.subscribe((event) => {
    events.push(event);
  });
  try {
    const sending = connection.send({ ...utterance(), chart });
    const change = await untilEvent(events, 'ui_change');
    time.advance(100);
    await sending;
    expect(withoutHistoryEvents(events).slice(-2)).toMatchObject([
      {
        type: 'error',
        runId: change.runId,
        changeId: change.changeId,
        code: 'ui_ack_timeout',
      },
      {
        type: 'finished',
        runId: change.runId,
        ok: false,
        reason: 'error',
        code: 'ui_ack_timeout',
        error: 'The UI acknowledgement did not arrive.',
      },
    ]);
    expect(events.some((event) => event.type === 'message')).toBe(false);
  } finally {
    connection.close();
    expect(time.pending()).toBe(0);
  }
});

test.each(['ui_apply_unknown', 'ui_ack_timeout'] as const)(
  'a partial clarification with a failed goal keeps %s and lets an independent queued utterance finish',
  async (code) => {
    const time = createFakeAgentRunTime();
    const events: AgentEvent[] = [];
    const chart = makeGridRequest();
    const first = { ...utterance(), chart };
    const next = {
      ...first,
      inputId: MessageId('input-2'),
      text: 'Show next week',
    };
    const planned: string[] = [];
    const { layout, executionPlan } = buildGridResponse({
      layout: {
        positions: [
          {
            instanceId: 'calendar-main',
            position: { row: 0, column: 0 },
            size: { width: 8, height: 4 },
          },
        ],
      },
      executionPlan: [{ instanceId: 'calendar-main', action: 'showWeek' }],
    });
    const connection = createEngine({
      logger: silentLogger,
      retry: false,
      planner: async ({ request }) => {
        const [reason] = request.context.updateReasons;
        if (reason?.type !== 'user_intent' || reason.id === undefined)
          throw new Error('Missing Planner goal');
        planned.push(reason.intent);
        if (reason.intent === next.text)
          return ok({
            type: 'needs_clarification',
            question: 'Which day next week?',
          });
        return ok({
          type: 'needs_clarification',
          question: 'Which week?',
          layout,
          executionPlan,
          verdicts: [{ id: reason.id, status: 'failed' }],
        });
      },
    }).openConnection({
      sessionId: SessionId('clarification-failed-goal'),
      user: null,
      clock: time.clock.now,
      scheduleTimeout: time.clock.scheduleTimeout,
      acknowledgementTimeoutMs: 100,
    });
    connection.subscribe((event) => events.push(event));
    try {
      const sending = connection.send(first);
      const change = await untilEvent(events, 'ui_change');
      expect(change.response.executionPlan).toHaveLength(1);
      const queued = connection.send(next);
      expect(planned).toEqual([first.text]);
      if (code === 'ui_apply_unknown') {
        await connection.send({
          type: 'ui_applied',
          acknowledgmentId: MessageId(),
          status: 'unknown',
          version: AGENT_WIRE_VERSION,
          changeId: change.changeId,
          chart: { ...chart, layout: change.response.layout },
          actionOutcomes: [{ ok: false }],
        });
      } else time.advance(100);
      await Promise.all([sending, queued]);
      const accepted = events.filter((event) => event.type === 'accepted');
      expect(accepted).toMatchObject([
        { inputId: first.inputId, runId: change.runId },
        { inputId: next.inputId, runId: expect.any(String) },
      ]);
      expect(accepted[1].runId).not.toBe(change.runId);
      const terminals = events.filter((event) => event.type === 'finished');
      expect(terminals).toMatchObject([
        { runId: change.runId, ok: false, reason: 'error', code },
        { runId: accepted[1].runId, ok: true, reply: 'Which day next week?' },
      ]);
      expect(terminals[0]).not.toHaveProperty('reply');
      expect(events.filter((event) => event.type === 'message')).toMatchObject([
        { runId: accepted[1].runId, delta: 'Which day next week?' },
      ]);
      expect(events.filter((event) => event.type === 'ui_change')).toEqual([
        change,
      ]);
      expect(planned).toEqual([first.text, next.text]);
    } finally {
      connection.close();
      expect(time.pending()).toBe(0);
    }
  },
);

test('the Engine accepts the largest acknowledgment deadline and rejects the next integer', () => {
  const engine = createEngine({
    logger: silentLogger,
    planner: async () =>
      ok({ type: 'needs_clarification', question: 'Which week?' }),
  });
  const scope = { sessionId: SessionId('deadline-options'), user: null };
  engine
    .openConnection({ ...scope, acknowledgementTimeoutMs: 2_147_483_647 })
    .close();
  expect(() =>
    engine.openConnection({
      ...scope,
      acknowledgementTimeoutMs: 2_147_483_648,
    }),
  ).toThrow(/acknowledgementTimeoutMs/);
  expect(() =>
    engine.openConnection({ ...scope, acknowledgementTimeoutMs: 25.5 }),
  ).toThrow(/acknowledgementTimeoutMs/);
});

test('a UI-only plan that changes nothing on a confirmed screen replies and finishes without a change or screenUnconfirmed', async () => {
  const events: AgentEvent[] = [];
  const chart = makeTilingRequest({
    instances: [],
    layout: { type: 'tiling', tree: [], instances: [] },
  });
  const connection = createEngine({
    logger: silentLogger,
    retry: false,
    planner: async () =>
      ok({
        type: 'plan',
        userMessage: 'Already there.',
        rationale: '',
        executionPlan: [],
        layout: { tree: [], instances: [] },
      }),
  }).openConnection({ sessionId: SessionId('no-op'), user: null });
  connection.subscribe((event) => {
    events.push(event);
  });
  await connection.send({ ...utterance(), chart });
  expect(events.map((event) => event.type)).toEqual([
    'placeholder',
    'accepted',
    'history',
    'history',
    'message',
    'finished',
  ]);
  expect(events.at(-1)).toMatchObject({ ok: true, reply: 'Already there.' });
  expect(events.at(-1)).not.toHaveProperty('screenUnconfirmed');
  connection.close();
});

test('a failed Planner ends its run once without exposing provider errors or private identity', async () => {
  const events: AgentEvent[] = [];
  let plannerInput: unknown;
  const engine = createEngine({
    logger: silentLogger,
    retry: false,
    planner: async (input) => {
      plannerInput = input;
      throw new Error('private-provider-secret');
    },
  });
  const connection = engine.openConnection({
    sessionId: SessionId('failure'),
    user: { id: 'private-user' },
    token: 'private-token',
    clock: () => 10,
  });
  connection.subscribe((event) => {
    events.push(event);
  });
  await connection.send(utterance());
  expect(events.map((event) => event.type)).toEqual([
    'placeholder',
    'accepted',
    'history',
    'error',
    'history',
    'finished',
  ]);
  const finished = events.filter((event) => event.type === 'finished');
  expect(events[4]).toMatchObject({
    type: 'history',
    entry: { uiOutcome: { failure: { code: finished[0]?.code } } },
  });
  expect(events[3]).toMatchObject({
    code: finished[0]?.code,
    runId: finished[0]?.runId,
  });
  expect(finished).toHaveLength(1);
  expect(finished[0]).toMatchObject({
    ok: false,
    reason: 'error',
    error: 'The UI request failed.',
  });
  expect(finished[0]).not.toHaveProperty('reply');
  expect(events.some((event) => event.type === 'message')).toBe(false);
  expect(events.some((event) => event.type === 'ui_change')).toBe(false);
  expect(JSON.stringify(events)).not.toContain('private-provider-secret');
  expect(JSON.stringify(plannerInput)).not.toContain('private-user');
  expect(JSON.stringify(plannerInput)).not.toContain('private-token');
  connection.close();
});

test('queued utterances plan against the acknowledged Chart rather than an earlier in-flight snapshot', async () => {
  const events: AgentEvent[] = [];
  const planned: unknown[] = [];
  const engine = createEngine({
    logger: silentLogger,
    retry: false,
    planner: async (input) => {
      planned.push(input.request.layout);
      return ok({
        type: 'plan',
        userMessage: 'Done.',
        rationale: '',
        executionPlan: [],
        layout: { type: 'tiling', tree: [], instances: [] },
      });
    },
  });
  const connection = engine.openConnection({
    sessionId: SessionId('queue'),
    user: null,
  });
  connection.subscribe((event) => {
    events.push(event);
  });
  const first = connection.send(utterance());
  const change = await untilEvent(events, 'ui_change');
  const second = connection.send({
    ...utterance(),
    inputId: MessageId('input-2'),
    text: 'Keep the Chart empty',
  });
  await settle();
  expect(planned).toHaveLength(1);
  const acknowledged = makeTilingRequest({
    instances: [],
    layout: { type: 'tiling', tree: [], instances: [] },
  });
  await acknowledge(connection, change, acknowledged);
  await first;
  await second;
  expect(planned[1]).toEqual({ type: 'tiling', tree: [], instances: [] });
  expect(events.filter((event) => event.type === 'finished')).toHaveLength(2);
  connection.close();
});

test('an utterance arriving while an earlier run plans re-plans that run on its newer Chart', async () => {
  const planned: unknown[] = [];
  const events: AgentEvent[] = [];
  const connection = createEngine({
    logger: silentLogger,
    retry: false,
    planner: async (input) => {
      planned.push(input.request.layout);
      return ok({
        type: 'plan',
        userMessage: 'Done.',
        rationale: '',
        executionPlan: [],
        layout: { tree: [], instances: [] },
      });
    },
  }).openConnection({ sessionId: SessionId('replanned'), user: null });
  connection.subscribe((event) => {
    events.push(event);
  });
  try {
    const earlier = connection.send(utterance());
    const newer = connection.send({
      ...utterance(),
      inputId: MessageId('newer'),
      chart: makeTilingRequest({
        instances: [],
        layout: { type: 'tiling', tree: [], instances: [] },
      }),
    });
    await earlier;
    await newer;
    expect(planned).toEqual([
      utterance().chart.layout,
      { type: 'tiling', tree: [], instances: [] },
      { type: 'tiling', tree: [], instances: [] },
    ]);
    expect(events.filter((event) => event.type === 'ui_change')).toEqual([]);
    expect(
      events
        .filter((event) => event.type === 'finished')
        .map((event) => event.ok),
    ).toEqual([true, true]);
  } finally {
    connection.close();
  }
});

test('a run that fails during planning leaves later queued utterances on the acknowledged Chart', async () => {
  const planned: unknown[] = [];
  const events: AgentEvent[] = [];
  const connection = createEngine({
    logger: silentLogger,
    retry: false,
    planner: async (input) => {
      planned.push(input.request.layout);
      if (planned.length === 2) throw new Error('provider unavailable');
      return ok({
        type: 'plan',
        userMessage: 'Done.',
        rationale: '',
        executionPlan: [],
        layout: { tree: [], instances: [] },
      });
    },
  }).openConnection({ sessionId: SessionId('failed-after-ack'), user: null });
  connection.subscribe((event) => {
    events.push(event);
  });
  try {
    const first = connection.send(utterance());
    const change = await untilEvent(events, 'ui_change');
    const failing = connection.send({
      ...utterance(),
      inputId: MessageId('failing'),
    });
    const later = connection.send({
      ...utterance(),
      inputId: MessageId('later'),
    });
    await acknowledge(
      connection,
      change,
      makeTilingRequest({
        instances: [],
        layout: { type: 'tiling', tree: [], instances: [] },
      }),
    );
    await first;
    await failing;
    await later;
    expect(planned.slice(1)).toEqual([
      { type: 'tiling', tree: [], instances: [] },
      { type: 'tiling', tree: [], instances: [] },
    ]);
  } finally {
    connection.close();
  }
});

test('a missing or failed Action outcome cannot turn a UI change into a successful reply', async () => {
  const events: AgentEvent[] = [];
  const chart = makeGridRequest();
  const connection = createEngine({
    logger: silentLogger,
    retry: false,
    planner: async () =>
      ok(
        buildGridResponse({
          executionPlan: [{ instanceId: 'calendar-main', action: 'showWeek' }],
        }),
      ),
  }).openConnection({ sessionId: SessionId('apply-failure'), user: null });
  connection.subscribe((event) => {
    events.push(event);
  });
  const sending = connection.send({ ...utterance(), chart });
  const change = await untilEvent(events, 'ui_change');
  await acknowledge(connection, change, chart);
  expect(events.at(-1)).toMatchObject({
    type: 'error',
    changeId: change.changeId,
    code: 'invalid_action_outcomes',
  });
  expect(events.some((event) => event.type === 'finished')).toBe(false);
  await connection.send({
    type: 'ui_applied',
    acknowledgmentId: MessageId(),
    status: 'unknown',
    version: AGENT_WIRE_VERSION,
    changeId: change.changeId,
    chart,
    actionOutcomes: [{ ok: false, error: 'untrusted-error-content' }],
  });
  await sending;
  expect(events.at(-1)).toMatchObject({
    type: 'finished',
    runId: change.runId,
    ok: false,
    reason: 'error',
    code: 'ui_apply_unknown',
  });
  expect(events.at(-1)).not.toHaveProperty('reply');
  expect(events.some((event) => event.type === 'message')).toBe(false);
  expect(JSON.stringify(events)).not.toContain('untrusted-error-content');
  connection.close();
});

test('an unacknowledged change fails only its own run with ui_ack_timeout and leaves no timer behind', async () => {
  const time = createFakeAgentRunTime();
  const events: AgentEvent[] = [];
  const connection = createEngine({
    logger: silentLogger,
    retry: false,
    planner: async () =>
      ok({
        type: 'plan',
        userMessage: 'Done.',
        rationale: '',
        executionPlan: [],
        layout: { tree: [], instances: [] },
      }),
  }).openConnection({
    sessionId: SessionId('timeout'),
    user: null,
    clock: time.clock.now,
    scheduleTimeout: time.clock.scheduleTimeout,
    acknowledgementTimeoutMs: 100,
  });
  connection.subscribe((event) => {
    events.push(event);
  });
  try {
    let sent = false;
    const sending = connection.send(utterance()).then(() => {
      sent = true;
    });
    const change = await untilEvent(events, 'ui_change');
    time.advance(99);
    await settle();
    expect(events.some((event) => event.type === 'finished')).toBe(false);
    expect(sent).toBe(false);
    time.advance(1);
    await sending;
    expect(withoutHistoryEvents(events).slice(-2)).toMatchObject([
      {
        type: 'error',
        runId: change.runId,
        changeId: change.changeId,
        code: 'ui_ack_timeout',
      },
      {
        type: 'finished',
        runId: change.runId,
        reason: 'error',
        ok: false,
        code: 'ui_ack_timeout',
        error: 'The UI acknowledgement did not arrive.',
        metrics: { elapsedMs: 100 },
      },
    ]);
    time.advance(100);
    await settle();
    expect(events.filter((event) => event.type === 'finished')).toHaveLength(1);
    expect(time.pending()).toBe(0);
  } finally {
    connection.close();
  }
});

test('a UI-only Planner call that outlives the planning timeout fails only its run and the queued utterance is planned next', async () => {
  const time = createFakeAgentRunTime();
  const events: AgentEvent[] = [];
  const signals: (AbortSignal | undefined)[] = [];
  const connection = createEngine({
    logger: silentLogger,
    retry: false,
    planner: async (_input, ctx) => {
      signals.push(ctx.signal);
      if (signals.length === 1)
        return new Promise<never>(() => {
          /* Never settles; only the planning timeout ends it. */
        });
      return ok({
        type: 'plan',
        userMessage: 'Done.',
        rationale: '',
        executionPlan: [],
        layout: { tree: [], instances: [] },
      });
    },
  }).openConnection({
    sessionId: SessionId('planning-timeout'),
    user: null,
    clock: time.clock.now,
    scheduleTimeout: time.clock.scheduleTimeout,
  });
  connection.subscribe((event) => {
    events.push(event);
  });
  try {
    let sent = false;
    const sending = connection
      .send({ ...utterance(), inputId: MessageId('slow') })
      .then(() => {
        sent = true;
      });
    const queued = connection.send({
      ...utterance(),
      inputId: MessageId('queued'),
    });
    await settle();
    expect(signals).toHaveLength(1);
    time.advance(29_999);
    await settle();
    expect(sent).toBe(false);
    expect(signals[0]?.aborted).toBe(false);
    time.advance(1);
    await sending;
    expect(signals[0]?.aborted).toBe(true);
    const slowRun = acceptedOf(events, 'slow');
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'error',
        runId: slowRun?.runId,
        code: 'planning_timeout',
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'finished',
        runId: slowRun?.runId,
        ok: false,
        reason: 'error',
        code: 'planning_timeout',
        error: 'The UI request failed.',
      }),
    );
    const change = await untilEvent(events, 'ui_change');
    expect(signals).toHaveLength(2);
    await acknowledge(connection, change);
    await queued;
    expect(events.at(-1)).toMatchObject({
      type: 'finished',
      ok: true,
      reply: 'Done.',
    });
    expect(time.pending()).toBe(0);
  } finally {
    connection.close();
  }
});

test('a client that does not acknowledge cannot grow an unbounded queue of paid Planner work', async () => {
  const events: AgentEvent[] = [];
  let plans = 0;
  const connection = createEngine({
    logger: silentLogger,
    retry: false,
    planner: async () => {
      plans++;
      return ok({
        type: 'plan',
        userMessage: 'Done.',
        rationale: '',
        executionPlan: [],
        layout: { tree: [], instances: [] },
      });
    },
  }).openConnection({ sessionId: SessionId('bounded'), user: null });
  connection.subscribe((event) => {
    events.push(event);
  });
  const sends: Promise<void>[] = [];
  try {
    sends.push(connection.send(utterance()));
    await untilEvent(events, 'ui_change');
    for (let index = 2; index <= 33; index++)
      sends.push(
        connection.send({
          ...utterance(),
          inputId: MessageId(`input-${index}`),
        }),
      );
    expect(events.at(-1)).toMatchObject({
      type: 'error',
      inputId: 'input-33',
      code: 'queue_full',
    });
    expect(events.filter((event) => event.type === 'accepted')).toHaveLength(
      32,
    );
    expect(plans).toBe(1);
  } finally {
    connection.close();
    await Promise.all(sends);
  }
});

test('thirty-two utterances held in planning fill the queue and a finishing run keeps its slot through its finished listeners', async () => {
  const events: AgentEvent[] = [];
  const held = Promise.withResolvers<void>();
  const connection = createAgentConnection(
    { sessionId: SessionId('held-planner'), user: null },
    {
      planner: async () => {
        await held.promise;
        return ok({ type: 'needs_clarification', question: 'Which one?' });
      },
      diagnostics: { run: () => undefined, session: () => undefined },
      logger: silentLogger,
    },
  );
  let fromFinished: Promise<void> | undefined;
  connection.subscribe((event) => {
    events.push(event);
    if (event.type === 'finished' && fromFinished === undefined)
      fromFinished = connection.send({
        ...utterance(),
        inputId: MessageId('from-finished'),
      });
  });
  const sends: Promise<void>[] = [];
  try {
    for (let index = 1; index <= 33; index++)
      sends.push(
        connection.send({
          ...utterance(),
          inputId: MessageId(`input-${index}`),
        }),
      );
    expect(events.at(-1)).toMatchObject({
      type: 'error',
      inputId: 'input-33',
      code: 'queue_full',
    });
    held.resolve();
    await sends[0];
    await fromFinished;
    const finishedAt = events.findIndex((event) => event.type === 'finished');
    expect(events[finishedAt + 1]).toMatchObject({
      type: 'error',
      inputId: 'from-finished',
      code: 'queue_full',
    });
    await connection.send({ ...utterance(), inputId: MessageId('after') });
    expect(
      events.find(
        (event) => event.type === 'accepted' && event.inputId === 'after',
      ),
    ).toBeDefined();
  } finally {
    connection.close();
    await Promise.all(sends);
  }
});

test('a throwing observer cannot strand a run or change event order for other observers', async () => {
  const connection = createEngine({
    logger: silentLogger,
    retry: false,
    planner: async () =>
      ok({
        type: 'plan',
        userMessage: 'Done.',
        rationale: '',
        executionPlan: [],
        layout: { tree: [], instances: [] },
      }),
  }).openConnection({ sessionId: SessionId('observer'), user: null });
  const events: AgentEvent[] = [];
  connection.subscribe(() => {
    throw new Error('observer failure');
  });
  connection.subscribe((event) => {
    events.push(event);
  });
  try {
    const sending = connection.send(utterance());
    const change = await untilEvent(events, 'ui_change');
    await acknowledge(connection, change);
    await sending;
    expect(events.map((event) => event.type)).toEqual([
      'placeholder',
      'accepted',
      'history',
      'ui_change',
      'history',
      'history',
      'message',
      'finished',
    ]);
  } finally {
    connection.close();
  }
});

test('observer-triggered inputs and acknowledgements keep one event order and reserve admission before callbacks', async () => {
  const connection = createEngine({
    logger: silentLogger,
    retry: false,
    planner: async () =>
      ok({
        type: 'plan',
        userMessage: 'Done.',
        rationale: '',
        executionPlan: [],
        layout: { tree: [], instances: [] },
      }),
  }).openConnection({ sessionId: SessionId('reentrant'), user: null });
  const observed: string[][] = [[], []];
  const sends: Promise<void>[] = [];
  connection.subscribe((event) => {
    observed[0].push(event.type);
    if (event.type === 'placeholder' && event.inputId === 'input-1')
      sends.push(
        connection.send({ ...utterance(), inputId: MessageId('input-2') }),
      );
    if (event.type === 'ui_change')
      sends.push(
        connection.send({
          type: 'ui_applied',
          acknowledgmentId: MessageId(),
          status: 'applied',
          version: AGENT_WIRE_VERSION,
          changeId: event.changeId,
          chart: utterance().chart,
          actionOutcomes: [],
        }),
      );
  });
  connection.subscribe((event) => {
    observed[1].push(event.type);
  });
  try {
    await connection.send(utterance());
    await Promise.all(sends);
    expect(observed[1]).toEqual([
      'placeholder',
      'accepted',
      'placeholder',
      'accepted',
      'history',
      'ui_change',
      'history',
      'history',
      'history',
      'message',
      'finished',
      'ui_change',
      'history',
      'history',
      'message',
      'finished',
    ]);
    expect(observed[0]).toEqual(observed[1]);
  } finally {
    connection.close();
  }
});

test('an unexpected planning-pipeline rejection finishes the run and releases its send promise', async () => {
  const events: AgentEvent[] = [];
  const connection = createEngine({
    logger: {
      ...silentLogger,
      debug: () => {
        throw new Error('private-pipeline-failure');
      },
    },
    retry: false,
    planner: async () =>
      ok({
        type: 'plan',
        userMessage: 'Done.',
        rationale: '',
        executionPlan: [],
        layout: { tree: [], instances: [] },
      }),
  }).openConnection({ sessionId: SessionId('pipeline-rejection'), user: null });
  connection.subscribe((event) => {
    events.push(event);
  });
  try {
    await connection.send(utterance());
    expect(events.at(-1)).toMatchObject({
      type: 'finished',
      ok: false,
      reason: 'error',
      code: 'internal_error',
    });
    expect(JSON.stringify(events)).not.toContain('private-pipeline-failure');
  } finally {
    connection.close();
  }
}, 1000);

test('server-minted run diagnostics remain isolated when two connections reuse a session and input id', async () => {
  const diagnostics: DiagnosticEvent[] = [];
  const engine = createEngine({
    logger: silentLogger,
    retry: false,
    planner: async () =>
      ok({
        type: 'plan',
        userMessage: 'Done.',
        rationale: '',
        executionPlan: [],
        layout: { tree: [], instances: [] },
      }),
  });
  const contents = new Map<DiagnosticEvent, () => unknown>();
  engine.observeDiagnostics?.((event, readContent) => {
    diagnostics.push(event);
    if (readContent) contents.set(event, readContent);
  });
  const first = engine.openConnection({
    sessionId: SessionId('shared'),
    user: { id: 'user-a' },
    token: 'private-token',
  });
  const second = engine.openConnection({
    sessionId: SessionId('shared'),
    user: { id: 'user-b' },
  });
  const changes: AgentEvent[] = [];
  first.subscribe((event) => {
    changes.push(event);
  });
  second.subscribe((event) => {
    changes.push(event);
  });
  try {
    const sends = [first.send(utterance()), second.send(utterance())];
    await untilEvent(changes, 'ui_change', 2);
    const runs: (string | null)[] = changes
      .filter((event) => event.type === 'accepted')
      .map((event) => event.runId);
    expect(new Set(runs).size).toBe(2);
    expect(
      diagnostics
        .filter((event) => event.kind === 'engine.planner.started')
        .map((event) => event.runId ?? null)
        .sort(),
    ).toEqual([...runs].sort());
    expect(
      new Set(
        diagnostics
          .map((event) => event.kind)
          .filter((kind) => kind.startsWith('engine.agent.')),
      ),
    ).toEqual(
      new Set([
        'engine.agent.input.accepted',
        'engine.agent.run.started',
        'engine.agent.screen_change.requested',
        'engine.agent.ui_change.emitted',
      ]),
    );
    for (const runId of runs) {
      const ofRun = diagnostics.filter((event) => event.runId === runId);
      const kinds = ofRun.map((event) => event.kind);
      expect(
        ofRun.find((event) => event.kind === 'engine.agent.run.started')
          ?.metadata,
      ).toEqual({ inputId: 'input-1', disposition: 'ui_only' });
      expect(kinds.indexOf('engine.agent.run.started')).toBeLessThan(
        kinds.indexOf('engine.planner.started'),
      );
      const emitted = ofRun.find(
        (event) => event.kind === 'engine.agent.ui_change.emitted',
      );
      const wireChange = changes.find(
        (event) => event.type === 'ui_change' && event.runId === runId,
      );
      if (!emitted || wireChange?.type !== 'ui_change')
        throw new Error('Missing UI change');
      expect(contents.get(emitted)?.()).toEqual({
        goals: ['Keep my calendar visible'],
        response: wireChange.response,
      });
    }
    expect(
      diagnostics.every(
        (event) =>
          !event.requestId &&
          runs.includes(event.runId ?? null) &&
          event.metadata.inputId === 'input-1',
      ),
    ).toBe(true);
    expect(JSON.stringify(diagnostics)).not.toContain('private-token');
    expect(JSON.stringify(diagnostics)).not.toContain('user-a');
    first.close();
    second.close();
    await Promise.all(sends);
  } finally {
    first.close();
    second.close();
  }
});

test('run diagnostics describe acknowledgement and termination without publishing the product stream as content', async () => {
  const diagnostics: DiagnosticEvent[] = [];
  const engine = createEngine({
    logger: silentLogger,
    retry: false,
    planner: async () =>
      ok({
        type: 'plan',
        userMessage: 'Done.',
        rationale: '',
        executionPlan: [],
        layout: { tree: [], instances: [] },
      }),
  });
  engine.observeDiagnostics?.((event) => {
    diagnostics.push(event);
  });
  const connection = engine.openConnection({
    sessionId: SessionId('lifecycle'),
    user: null,
  });
  let change: Extract<AgentEvent, { type: 'ui_change' }> | undefined;
  let finished: Extract<AgentEvent, { type: 'finished' }> | undefined;
  connection.subscribe((event) => {
    if (event.type === 'ui_change') change = event;
    if (event.type === 'finished') finished = event;
  });
  try {
    const sending = connection.send(utterance());
    await settle();
    if (!change) throw new Error('Missing UI change');
    await acknowledge(connection, change);
    await sending;
    expect(diagnostics.map((event) => event.kind)).toContain(
      'engine.agent.ui_change.applied',
    );
    if (!finished) throw new Error('Missing finished event');
    expect(diagnostics.at(-1)).toMatchObject({
      kind: 'engine.agent.run.finished',
      runId: change.runId,
      metadata: {
        reason: 'completed',
        outcome: 'succeeded',
        durationMs: finished.metrics.elapsedMs,
      },
    });
    expect(diagnostics.every((event) => event.content === undefined)).toBe(
      true,
    );
  } finally {
    connection.close();
  }
});

test('host debug logs follow the event stream with correlation fields only and stop at close', async () => {
  const logs: { message: string; data?: Record<string, unknown> }[] = [];
  const gate = Promise.withResolvers<void>();
  let plans = 0;
  const connection = createEngine({
    logger: {
      ...silentLogger,
      debug: (message, data) => {
        logs.push({ message, data });
      },
    },
    retry: false,
    planner: async () => {
      if (++plans > 1) await gate.promise;
      return ok({
        type: 'plan',
        userMessage: 'Your private calendar is visible.',
        rationale: '',
        executionPlan: [],
        layout: { tree: [], instances: [] },
      });
    },
  }).openConnection({
    sessionId: SessionId('logged'),
    user: { id: 'private-user' },
    token: 'private-token',
  });
  let change: Extract<AgentEvent, { type: 'ui_change' }> | undefined;
  connection.subscribe((event) => {
    if (event.type === 'ui_change') change = event;
  });
  const agentLogs = () =>
    logs.filter((entry) => entry.message.startsWith('agent.'));
  try {
    const sending = connection.send(utterance());
    await settle();
    if (!change) throw new Error('Missing UI change');
    await acknowledge(connection, change);
    await sending;
    expect(agentLogs().map((entry) => entry.message)).toEqual([
      'agent.placeholder',
      'agent.accepted',
      'agent.history',
      'agent.ui_change',
      'agent.history',
      'agent.history',
      'agent.message',
      'agent.finished',
    ]);
    expect(agentLogs().map((entry) => entry.data)).toEqual([
      { sessionId: 'logged', inputId: 'input-1' },
      {
        sessionId: 'logged',
        inputId: 'input-1',
        runId: change.runId,
        disposition: 'ui_only',
      },
      { sessionId: 'logged' },
      { sessionId: 'logged', runId: change.runId, changeId: change.changeId },
      { sessionId: 'logged' },
      { sessionId: 'logged' },
      { sessionId: 'logged', runId: change.runId },
      {
        sessionId: 'logged',
        runId: change.runId,
        ok: true,
        reason: 'completed',
      },
    ]);
    const logged = JSON.stringify(logs.map((entry) => entry.data));
    for (const secret of [
      'Keep my calendar visible',
      'Your private calendar is visible.',
      'private-user',
      'private-token',
    ])
      expect(logged).not.toContain(secret);

    const pending = connection.send({
      ...utterance(),
      inputId: MessageId('input-2'),
    });
    expect(agentLogs()).toHaveLength(11);
    connection.close();
    gate.resolve();
    await pending;
    await connection.send({ ...utterance(), inputId: MessageId('input-3') });
    expect(agentLogs()).toHaveLength(11);
  } finally {
    connection.close();
  }
});

test('closing from a placeholder observer releases admission without starting paid work or notifying later listeners', async () => {
  let plans = 0;
  const engine = createEngine({
    logger: silentLogger,
    retry: false,
    planner: async () => {
      plans++;
      throw new Error('must not plan');
    },
  });
  const connection = engine.openConnection({
    sessionId: SessionId('close-observer'),
    user: null,
  });
  const events: AgentEvent[] = [];
  connection.subscribe(() => {
    connection.close();
  });
  connection.subscribe((event) => {
    events.push(event);
  });
  await connection.send(utterance());
  expect(plans).toBe(0);
  expect(events).toEqual([]);
});

test('diagnostic observers cannot put another input ahead of the input being accepted', async () => {
  const engine = createEngine({
    logger: silentLogger,
    retry: false,
    planner: async () => {
      throw new Error('provider unavailable');
    },
  });
  const connection = engine.openConnection({
    sessionId: SessionId('diagnostic-reentrancy'),
    user: null,
  });
  const inputs: string[] = [];
  let nested: Promise<void> | undefined;
  connection.subscribe((event) => {
    if (event.type === 'placeholder') inputs.push(event.inputId);
  });
  engine.observeDiagnostics?.((event) => {
    if (
      event.kind === 'engine.agent.input.accepted' &&
      event.metadata.inputId === 'input-1'
    )
      nested = connection.send({
        ...utterance(),
        inputId: MessageId('input-2'),
      });
  });
  try {
    await connection.send(utterance());
    await nested;
    expect(inputs).toEqual(['input-1', 'input-2']);
  } finally {
    connection.close();
  }
});

test('a timeout fails only that run, the queued run is planned next, and a later input plans on its own Chart', async () => {
  const time = createFakeAgentRunTime();
  const planned: unknown[] = [];
  const events: AgentEvent[] = [];
  const connection = createEngine({
    logger: silentLogger,
    retry: false,
    planner: async (input) => {
      planned.push(input.request.layout);
      return ok({
        type: 'plan',
        userMessage: 'Done.',
        rationale: '',
        executionPlan: [],
        layout: { tree: [], instances: [] },
      });
    },
  }).openConnection({
    sessionId: SessionId('recover-timeout'),
    user: null,
    scheduleTimeout: time.clock.scheduleTimeout,
    acknowledgementTimeoutMs: 100,
  });
  connection.subscribe((event) => {
    events.push(event);
  });
  try {
    const timedOut = connection.send(utterance());
    await untilEvent(events, 'ui_change');
    const queued = connection.send({
      ...utterance(),
      inputId: MessageId('queued'),
      chart: makeTilingRequest({
        instances: [],
        layout: {
          type: 'tiling',
          tree: [],
          instances: [],
        },
      }),
    });
    await settle();
    expect(planned).toHaveLength(1);
    time.advance(100);
    await timedOut;
    const queuedChange = await untilEvent(events, 'ui_change', 2);
    expect(planned).toHaveLength(2);
    expect(planned[1]).toEqual(utterance().chart.layout);
    expect(
      events
        .filter((event) => event.type === 'error')
        .map((event) => event.code),
    ).toEqual(['ui_ack_timeout']);
    await acknowledge(connection, queuedChange);
    await queued;
    expect(
      events
        .filter((event) => event.type === 'finished')
        .map((event) => event.reason),
    ).toEqual(['error', 'completed']);
    await connection.send({
      ...utterance(),
      inputId: MessageId('fresh'),
      chart: makeTilingRequest({
        instances: [],
        layout: { type: 'tiling', tree: [], instances: [] },
      }),
    });
    expect(planned[2]).toEqual({ type: 'tiling', tree: [], instances: [] });
  } finally {
    connection.close();
    expect(time.pending()).toBe(0);
  }
});

test('a queued no-op plan on the screen a timed-out change left unconfirmed replies and finishes with screenUnconfirmed', async () => {
  const time = createFakeAgentRunTime();
  const events: AgentEvent[] = [];
  const preTimeout = utterance().chart.layout;
  if (preTimeout.type !== 'tiling') throw new Error('Expected a tiling Chart');
  let plans = 0;
  const connection = createEngine({
    logger: silentLogger,
    retry: false,
    planner: async () => {
      plans += 1;
      return ok({
        type: 'plan',
        userMessage: plans === 1 ? 'Cleared.' : 'Already there.',
        rationale: '',
        executionPlan: [],
        layout:
          plans === 1
            ? { tree: [], instances: [] }
            : { tree: preTimeout.tree, instances: preTimeout.instances },
      });
    },
  }).openConnection({
    sessionId: SessionId('unconfirmed-no-op'),
    user: null,
    scheduleTimeout: time.clock.scheduleTimeout,
    acknowledgementTimeoutMs: 100,
  });
  connection.subscribe((event) => {
    events.push(event);
  });
  try {
    const timedOut = connection.send(utterance());
    await untilEvent(events, 'ui_change');
    const queued = connection.send({
      ...utterance(),
      inputId: MessageId('queued'),
    });
    await settle();
    time.advance(100);
    await timedOut;
    await queued;
    expect(plans).toBe(2);
    const queuedRun = acceptedOf(events, 'queued');
    const queuedEvents = events.filter(
      (event) => 'runId' in event && event.runId === queuedRun?.runId,
    );
    expect(queuedEvents.map((event) => event.type)).toEqual([
      'accepted',
      'message',
      'finished',
    ]);
    expect(queuedEvents.at(-1)).toMatchObject({
      ok: true,
      reason: 'completed',
      reply: 'Already there.',
      screenUnconfirmed: true,
    });
    expect(events.filter((event) => event.type === 'ui_change')).toHaveLength(
      1,
    );
    await connection.send({ ...utterance(), inputId: MessageId('fresh') });
    const freshRun = acceptedOf(events, 'fresh');
    const freshFinished = events.find(
      (event) => event.type === 'finished' && event.runId === freshRun?.runId,
    );
    expect(freshFinished).toMatchObject({ ok: true, reply: 'Already there.' });
    expect(freshFinished).not.toHaveProperty('screenUnconfirmed');
  } finally {
    connection.close();
    expect(time.pending()).toBe(0);
  }
});

test('the input-id bound rejects new work without forgetting an old input that could repeat effects', async () => {
  let plans = 0;
  const events: AgentEvent[] = [];
  const connection = createEngine({
    logger: silentLogger,
    retry: false,
    planner: async () => {
      plans++;
      throw new Error('provider unavailable');
    },
  }).openConnection({ sessionId: SessionId('seen-capacity'), user: null });
  connection.subscribe((event) => {
    if (event.type === 'error' && event.changeId === undefined)
      events.push(event);
  });
  try {
    for (let index = 0; index < 4096; index++)
      await connection.send({
        ...utterance(),
        inputId: MessageId(`remember-${index}`),
      });
    await connection.send({
      ...utterance(),
      inputId: MessageId('remember-4096'),
    });
    await connection.send({ ...utterance(), inputId: MessageId('remember-0') });
    expect(events).toMatchObject([
      { type: 'error', code: 'session_capacity', inputId: 'remember-4096' },
    ]);
    expect(plans).toBe(4096);
  } finally {
    connection.close();
  }
});

test('an acknowledgement repeated from the run it finishes is unknown and cannot finish that run twice', async () => {
  const events: AgentEvent[] = [];
  const connection = createEngine({
    logger: silentLogger,
    retry: false,
    planner: async () =>
      ok({
        type: 'plan',
        userMessage: 'Done.',
        rationale: '',
        executionPlan: [],
        layout: { tree: [], instances: [] },
      }),
  }).openConnection({ sessionId: SessionId('repeated-ack'), user: null });
  let change: Extract<AgentEvent, { type: 'ui_change' }> | undefined;
  const repeats: Promise<void>[] = [];
  const acknowledge = (changeId: ChangeId) =>
    connection.send({
      type: 'ui_applied',
      acknowledgmentId: MessageId(),
      status: 'applied',
      version: AGENT_WIRE_VERSION,
      changeId,
      chart: utterance().chart,
      actionOutcomes: [],
    });
  connection.subscribe((event) => {
    events.push(event);
    if (event.type === 'ui_change') change = event;
    if (event.type === 'message' && change)
      repeats.push(acknowledge(change.changeId));
  });
  try {
    const sending = connection.send(utterance());
    await settle();
    if (!change) throw new Error('Missing change');
    await acknowledge(change.changeId);
    await sending;
    await Promise.all(repeats);
    expect(events.map((event) => event.type)).toEqual([
      'placeholder',
      'accepted',
      'history',
      'ui_change',
      'history',
      'history',
      'message',
      'finished',
      'error',
    ]);
    expect(events.at(-1)).toMatchObject({
      changeId: change.changeId,
      code: 'unknown_change',
    });
  } finally {
    connection.close();
  }
});

test('an utterance sent while a timed-out run finishes is planned and nothing is cancelled', async () => {
  const time = createFakeAgentRunTime();
  const planned: unknown[] = [];
  const events: AgentEvent[] = [];
  const connection = createEngine({
    logger: silentLogger,
    retry: false,
    planner: async (input) => {
      planned.push(input.request.layout);
      return ok({
        type: 'plan',
        userMessage: 'Done.',
        rationale: '',
        executionPlan: [],
        layout: { tree: [], instances: [] },
      });
    },
  }).openConnection({
    sessionId: SessionId('retry-after-timeout'),
    user: null,
    scheduleTimeout: time.clock.scheduleTimeout,
    acknowledgementTimeoutMs: 100,
  });
  let retry: Promise<void> | undefined;
  connection.subscribe((event) => {
    events.push(event);
    if (event.type === 'finished' && !retry)
      retry = connection.send({
        ...utterance(),
        inputId: MessageId('retry'),
        chart: makeTilingRequest({
          instances: [],
          layout: { type: 'tiling', tree: [], instances: [] },
        }),
      });
  });
  try {
    const timedOut = connection.send(utterance());
    await untilEvent(events, 'ui_change');
    const queued = connection.send({
      ...utterance(),
      inputId: MessageId('queued'),
    });
    time.advance(100);
    await timedOut;
    await queued;
    await retry;
    const retried = events
      .filter((event) => event.type === 'accepted')
      .find((event) => event.inputId === 'retry');
    expect(retried).toBeDefined();
    expect(
      events
        .filter((event) => event.type === 'finished')
        .map((event) => event.reason),
    ).toEqual(['error', 'completed', 'completed']);
    expect(events.at(-1)).toMatchObject({
      type: 'finished',
      runId: retried?.runId,
      ok: true,
    });
    expect(planned.at(-1)).toEqual({
      type: 'tiling',
      tree: [],
      instances: [],
    });
  } finally {
    connection.close();
  }
});

const expectErrorObserverSendIsPlanned = async (trigger: unknown) => {
  const events: AgentEvent[] = [];
  let plans = 0;
  const connection = createEngine({
    logger: silentLogger,
    retry: false,
    planner: async () => {
      plans++;
      return ok({
        type: 'plan',
        userMessage: 'Done.',
        rationale: '',
        executionPlan: [],
        layout: { tree: [], instances: [] },
      });
    },
  }).openConnection({ sessionId: SessionId('error-observer'), user: null });
  let followUp: Promise<void> | undefined;
  connection.subscribe((event) => {
    if (event.type === 'error' && followUp === undefined)
      followUp = connection.send(utterance());
  });
  connection.subscribe((event) => {
    events.push(event);
  });
  try {
    await connection.send(trigger);
    expect(followUp).toBeDefined();
    await acknowledge(connection, await untilEvent(events, 'ui_change'));
    await followUp;
    expect(plans).toBe(1);
    expect(events.map((event) => event.type).slice(0, 5)).toEqual([
      'error',
      'placeholder',
      'accepted',
      'history',
      'ui_change',
    ]);
  } finally {
    connection.close();
  }
};

test('an utterance sent from an unknown acknowledgement error observer is planned without further input', async () => {
  await expectErrorObserverSendIsPlanned({
    type: 'ui_applied',
    acknowledgmentId: MessageId(),
    status: 'applied',
    version: AGENT_WIRE_VERSION,
    changeId: 'unknown-change',
    chart: utterance().chart,
    actionOutcomes: [],
  });
});

test('an utterance sent from an admission rejection error observer is planned without further input', async () => {
  await expectErrorObserverSendIsPlanned({
    type: 'unknown',
    version: AGENT_WIRE_VERSION,
    inputId: 'bad-input',
  });
});

test('an utterance queued behind a run is planned when an error observer sends a corrected acknowledgement', async () => {
  const events: AgentEvent[] = [];
  const chart = makeGridRequest();
  let plans = 0;
  const connection = createEngine({
    logger: silentLogger,
    retry: false,
    planner: async () => {
      plans++;
      return ok(
        buildGridResponse({
          executionPlan: [{ instanceId: 'calendar-main', action: 'showWeek' }],
        }),
      );
    },
  }).openConnection({ sessionId: SessionId('corrected-ack'), user: null });
  connection.subscribe((event) => {
    events.push(event);
  });
  try {
    const first = connection.send({ ...utterance(), chart });
    const change = await untilEvent(events, 'ui_change');
    const queued = connection.send({
      ...utterance(),
      inputId: MessageId('input-2'),
      chart,
    });
    let corrected = false;
    connection.subscribe((event) => {
      if (
        event.type === 'error' &&
        event.code === 'invalid_action_outcomes' &&
        !corrected
      ) {
        corrected = true;
        void connection.send({
          type: 'ui_applied',
          acknowledgmentId: MessageId(),
          status: 'applied',
          version: AGENT_WIRE_VERSION,
          changeId: change.changeId,
          chart,
          actionOutcomes: [{ ok: true }],
        });
      }
    });
    await connection.send({
      type: 'ui_applied',
      acknowledgmentId: MessageId(),
      status: 'applied',
      version: AGENT_WIRE_VERSION,
      changeId: change.changeId,
      chart,
      actionOutcomes: [],
    });
    await first;
    const queuedChange = await untilEvent(events, 'ui_change', 2);
    await connection.send({
      type: 'ui_applied',
      acknowledgmentId: MessageId(),
      status: 'applied',
      version: AGENT_WIRE_VERSION,
      changeId: queuedChange.changeId,
      chart,
      actionOutcomes: [{ ok: true }],
    });
    await queued;
    expect(plans).toBe(2);
    expect(events.filter((event) => event.type === 'ui_change')).toHaveLength(
      2,
    );
  } finally {
    connection.close();
  }
});

test('a UI-only utterance reads back as a turn with the Planner reply and its UI change, and a no-op plan adds no UI change', async () => {
  const events: AgentEvent[] = [];
  const emptyChart = makeTilingRequest({
    instances: [],
    layout: { type: 'tiling', tree: [], instances: [] },
  });
  const replies = ['Your calendar is hidden.', 'Already there.'];
  const connection = createEngine({
    logger: silentLogger,
    retry: false,
    planner: async () =>
      ok({
        type: 'plan',
        userMessage: replies.shift() ?? '',
        rationale: '',
        executionPlan: [],
        layout: { tree: [], instances: [] },
      }),
  }).openConnection({
    sessionId: SessionId('ui-only-history'),
    user: { id: 'private-user' },
    token: 'private-token',
    wallClock: () => 1_700_000_000_000,
  });
  connection.subscribe((event) => {
    events.push(event);
  });

  const sending = connection.send(utterance());
  const change = await untilEvent(events, 'ui_change');
  await acknowledge(connection, change, emptyChart);
  await sending;
  await connection.send({
    ...utterance(),
    inputId: MessageId('input-2'),
    text: 'Hide it again',
    chart: emptyChart,
  });

  const history = await connection.getHistory();
  expect(history).toMatchObject([
    {
      kind: 'turn',
      id: MessageId('input-1'),
      sessionId: SessionId('ui-only-history'),
      timestamp: 1_700_000_000_000,
      userIntent: 'Keep my calendar visible',
      assistantMessage: 'Your calendar is hidden.',
      uiChange: 'applied: "Keep my calendar visible"',
      uiOutcome: { settlement: { application: { status: 'applied' } } },
    },
    {
      kind: 'turn',
      id: MessageId('input-2'),
      sessionId: SessionId('ui-only-history'),
      timestamp: 1_700_000_000_000,
      userIntent: 'Hide it again',
      assistantMessage: 'Already there.',
      uiOutcome: { settlement: { application: { status: 'not_dispatched' } } },
    },
  ]);
  expect(SessionHistoryEntryArraySchema.safeParse(history).success).toBe(true);
  expect(JSON.stringify(history)).not.toContain('private-');
  connection.close();
});

test('a UI-only clarification reads back with the question as the reply', async () => {
  const connection = createEngine({
    logger: silentLogger,
    retry: false,
    planner: async () =>
      ok({ type: 'needs_clarification', question: 'Which calendar?' }),
  }).openConnection({
    sessionId: SessionId('ui-only-clarification'),
    user: null,
    wallClock: () => 7,
  });

  expect(await connection.getHistory()).toEqual([]);
  await connection.send(utterance());

  expect(await connection.getHistory()).toMatchObject([
    {
      kind: 'turn',
      id: MessageId('input-1'),
      sessionId: SessionId('ui-only-clarification'),
      timestamp: 7,
      userIntent: 'Keep my calendar visible',
      assistantMessage: 'Which calendar?',
      uiOutcome: {
        settlement: { goals: [], application: { status: 'not_dispatched' } },
      },
    },
  ]);
  connection.close();
  expect(await connection.getHistory()).toEqual([]);
});

test('a UI-only connection interleaves an injected assistant message with its turns and dedupes a repeat', async () => {
  const sessionId = SessionId('ui-only-injection');
  const emptyChart = makeTilingRequest({
    instances: [],
    layout: { type: 'tiling', tree: [], instances: [] },
  });
  const replies = ['Already there.', 'Still there.'];
  const connection = createEngine({
    logger: silentLogger,
    retry: false,
    planner: async () =>
      ok({
        type: 'plan',
        userMessage: replies.shift() ?? '',
        rationale: '',
        executionPlan: [],
        layout: { tree: [], instances: [] },
      }),
  }).openConnection({ sessionId, user: null, wallClock: () => 7 });
  const injection = AssistantInjectionMessage({
    sessionId,
    content: 'Your refund was approved.',
    id: MessageId('injected-1'),
    timestamp: 8,
  });

  await connection.send({ ...utterance(), chart: emptyChart });
  expect(await connection.addAssistantMessage(injection)).toEqual({
    ok: true,
    outcome: 'inserted',
  });
  await connection.send({
    ...utterance(),
    inputId: MessageId('input-2'),
    text: 'Is it still there?',
    chart: emptyChart,
  });
  expect(await connection.addAssistantMessage(injection)).toEqual({
    ok: true,
    outcome: 'deduped',
  });

  const history = await connection.getHistory();
  expect(history).toMatchObject([
    {
      kind: 'turn',
      id: MessageId('input-1'),
      sessionId,
      timestamp: 7,
      userIntent: 'Keep my calendar visible',
      assistantMessage: 'Already there.',
    },
    {
      kind: 'injection',
      id: MessageId('injected-1'),
      sessionId,
      timestamp: 8,
      content: 'Your refund was approved.',
    },
    {
      kind: 'turn',
      id: MessageId('input-2'),
      sessionId,
      timestamp: 7,
      userIntent: 'Is it still there?',
      assistantMessage: 'Still there.',
    },
  ]);
  expect(SessionHistoryEntryArraySchema.safeParse(history).success).toBe(true);
  connection.close();
});

test('the injected message id bound refuses a new id with session_capacity while an earlier id still dedupes', async () => {
  const sessionId = SessionId('injection-capacity');
  const connection = createAgentConnection(
    { sessionId, user: null },
    {
      planner: async () => {
        throw new Error('never planned');
      },
      diagnostics: { run: () => undefined, session: () => undefined },
      logger: silentLogger,
    },
  );
  const injection = (index: number) =>
    AssistantInjectionMessage({
      sessionId,
      content: 'x',
      id: MessageId(`injected-${index}`),
      timestamp: index,
    });

  for (let index = 0; index < 4096; index++)
    expect(await connection.addAssistantMessage(injection(index))).toEqual({
      ok: true,
      outcome: 'inserted',
    });

  expect(await connection.addAssistantMessage(injection(4096))).toEqual({
    ok: false,
    code: 'session_capacity',
    error: expect.any(String),
  });
  expect(await connection.addAssistantMessage(injection(0))).toEqual({
    ok: true,
    outcome: 'deduped',
  });
  expect(await connection.getHistory()).toHaveLength(4096);
  connection.close();
});

test.each([
  [
    'a failed Planner verdict',
    'planning_failed',
    (async (input) => {
      const [reason] = input.request.context.updateReasons;
      if (reason?.type !== 'user_intent' || reason.id === undefined)
        throw new Error('no user intent reason id');
      return ok({
        type: 'needs_clarification',
        question: 'private-question',
        verdicts: [{ id: reason.id, status: 'failed' }],
      });
    }) satisfies ClarifyingPlanner,
  ],
  [
    'a throwing Planner',
    expect.any(String),
    (async () => {
      throw new Error('private-provider-secret');
    }) satisfies ClarifyingPlanner,
  ],
] as const)(
  'a UI-only run that fails planning on %s reads back as a turn with no reply and no UI change',
  async (_label, code, planner) => {
    const connection = createEngine({
      logger: silentLogger,
      retry: false,
      planner,
    }).openConnection({
      sessionId: SessionId('ui-only-planning-failed'),
      user: null,
      wallClock: () => 7,
    });
    const events: AgentEvent[] = [];
    connection.subscribe((event) => {
      events.push(event);
    });

    await connection.send(utterance());

    expect(events.at(-1)).toMatchObject({
      type: 'finished',
      ok: false,
      reason: 'error',
      code,
    });
    expect(events.some((event) => event.type === 'ui_change')).toBe(false);
    const history = await connection.getHistory();
    expect(history).toMatchObject([
      {
        kind: 'turn',
        id: MessageId('input-1'),
        sessionId: SessionId('ui-only-planning-failed'),
        timestamp: 7,
        userIntent: 'Keep my calendar visible',
      },
    ]);
    expect(history[0]).not.toHaveProperty('assistantMessage');
    expect(history[0]).not.toHaveProperty('uiChange');
    expect(JSON.stringify(history)).not.toContain('private-');
    connection.close();
  },
);

test('a UI-only run whose change fails to apply reads back with its UI change and no reply', async () => {
  const events: AgentEvent[] = [];
  const chart = makeGridRequest();
  const connection = createEngine({
    logger: silentLogger,
    retry: false,
    planner: async () =>
      ok({
        ...buildGridResponse({
          executionPlan: [{ instanceId: 'calendar-main', action: 'showWeek' }],
        }),
        userMessage: 'Showing your week.',
      }),
  }).openConnection({
    sessionId: SessionId('ui-only-apply-failed'),
    user: null,
    wallClock: () => 7,
  });
  connection.subscribe((event) => {
    events.push(event);
  });

  const sending = connection.send({ ...utterance(), chart });
  const change = await untilEvent(events, 'ui_change');
  await connection.send({
    type: 'ui_applied',
    acknowledgmentId: MessageId(),
    status: 'unknown',
    version: AGENT_WIRE_VERSION,
    changeId: change.changeId,
    chart,
    actionOutcomes: [{ ok: false, error: 'untrusted-error-content' }],
  });
  await sending;

  expect(events.at(-1)).toMatchObject({
    type: 'finished',
    ok: false,
    code: 'ui_apply_unknown',
  });
  const history = await connection.getHistory();
  expect(history).toMatchObject([
    {
      kind: 'turn',
      id: MessageId('input-1'),
      sessionId: SessionId('ui-only-apply-failed'),
      timestamp: 7,
      userIntent: 'Keep my calendar visible',
      uiChange:
        'unknown (some steps may not have run): "Keep my calendar visible"',
    },
  ]);
  expect(history[0]).not.toHaveProperty('assistantMessage');
  expect(JSON.stringify(history)).not.toContain('untrusted-error-content');
  connection.close();
});

test('a UI-only run whose change is never acknowledged reads back with its UI change and no reply', async () => {
  const time = createFakeAgentRunTime();
  const events: AgentEvent[] = [];
  const connection = createEngine({
    logger: silentLogger,
    retry: false,
    planner: async () =>
      ok({
        type: 'plan',
        userMessage: 'Done.',
        rationale: '',
        executionPlan: [],
        layout: { tree: [], instances: [] },
      }),
  }).openConnection({
    sessionId: SessionId('ui-only-ack-timeout'),
    user: null,
    wallClock: () => 7,
    clock: time.clock.now,
    scheduleTimeout: time.clock.scheduleTimeout,
    acknowledgementTimeoutMs: 100,
  });
  connection.subscribe((event) => {
    events.push(event);
  });
  try {
    const sending = connection.send(utterance());
    await untilEvent(events, 'ui_change');
    time.advance(100);
    await sending;

    expect(events.at(-1)).toMatchObject({
      type: 'finished',
      ok: false,
      code: 'ui_ack_timeout',
    });
    const history = await connection.getHistory();
    expect(history).toMatchObject([
      {
        kind: 'turn',
        id: MessageId('input-1'),
        sessionId: SessionId('ui-only-ack-timeout'),
        timestamp: 7,
        userIntent: 'Keep my calendar visible',
        uiChange:
          'unknown (the screen did not confirm): "Keep my calendar visible"',
        uiOutcome: { failure: { code: 'ui_ack_timeout' } },
      },
    ]);
    expect(history[0]).not.toHaveProperty('assistantMessage');
  } finally {
    connection.close();
  }
});

test('a UI-only clarification with a partial change reads back with the question as the reply and its UI change', async () => {
  const events: AgentEvent[] = [];
  const chart = makeGridRequest();
  const { layout, executionPlan } = buildGridResponse({
    executionPlan: [{ instanceId: 'calendar-main', action: 'showWeek' }],
  });
  const connection = createEngine({
    logger: silentLogger,
    retry: false,
    planner: async () =>
      ok({
        type: 'needs_clarification',
        question: 'Which calendar?',
        options: ['Work', 'Personal'],
        layout,
        executionPlan,
      }),
  }).openConnection({
    sessionId: SessionId('ui-only-partial-clarification'),
    user: null,
    wallClock: () => 7,
  });
  connection.subscribe((event) => {
    events.push(event);
  });

  const sending = connection.send({ ...utterance(), chart });
  const change = await untilEvent(events, 'ui_change');
  await connection.send({
    type: 'ui_applied',
    acknowledgmentId: MessageId(),
    status: 'applied',
    version: AGENT_WIRE_VERSION,
    changeId: change.changeId,
    chart,
    actionOutcomes: [{ ok: true }],
  });
  await sending;

  expect(events.at(-1)).toMatchObject({ type: 'finished', ok: true });
  expect(await connection.getHistory()).toMatchObject([
    {
      kind: 'turn',
      id: MessageId('input-1'),
      sessionId: SessionId('ui-only-partial-clarification'),
      timestamp: 7,
      userIntent: 'Keep my calendar visible',
      assistantMessage: 'Which calendar?\nWork, Personal',
      uiChange: 'needs clarification: "Keep my calendar visible"',
    },
  ]);
  connection.close();
});

async function untilEvent<Type extends AgentEvent['type']>(
  events: readonly AgentEvent[],
  type: Type,
  count = 1,
): Promise<Extract<AgentEvent, { type: Type }>> {
  for (let tick = 0; tick < 1_000; tick++) {
    const found = events.filter(
      (event): event is Extract<AgentEvent, { type: Type }> =>
        event.type === type,
    );
    const event = found[count - 1];
    if (event !== undefined) return event;
    await Promise.resolve();
  }
  throw new Error(`Missing ${type} event ${count}`);
}

function acceptedOf(
  events: readonly AgentEvent[],
  inputId: string,
): Extract<AgentEvent, { type: 'accepted' }> | undefined {
  return events.find(
    (event): event is Extract<AgentEvent, { type: 'accepted' }> =>
      event.type === 'accepted' && event.inputId === inputId,
  );
}

async function settle(): Promise<void> {
  for (let tick = 0; tick < 50; tick++) await Promise.resolve();
}

function acknowledge(
  connection: AgentConnection,
  change: { readonly changeId: ChangeId },
  chart: ChartRequest = utterance().chart,
): Promise<void> {
  return connection.send({
    type: 'ui_applied',
    acknowledgmentId: MessageId(),
    status: 'applied',
    version: AGENT_WIRE_VERSION,
    changeId: change.changeId,
    chart,
    actionOutcomes: [],
  });
}

function withoutHistoryEvents(events: readonly AgentEvent[]): AgentEvent[] {
  return events.filter((event) => event.type !== 'history');
}
