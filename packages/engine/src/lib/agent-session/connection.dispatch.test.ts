import { expect, mock, test } from 'bun:test';

import {
  AGENT_WIRE_VERSION,
  type AgentChartRequestInput,
  type AgentEvent,
  type AgentUiAppliedInput,
  type ChartRequest,
  type DiagnosticEvent,
  InstanceId,
  MessageId,
  ok,
  type PlannerReasonVerdict,
  SessionId,
  type UpdateReason,
} from '@maelstrom-co/protocol';
import { install } from '@sinonjs/fake-timers';

import {
  type AgentConnection,
  createEngine,
  createInMemoryStore,
  type Engine,
  type OpenConnectionOptions,
  type PlanningInput,
} from '../../index.js';
import {
  buildGridResponse,
  makeGridRequest,
  makeTilingRequest,
  silentLogger,
} from '../__test-helpers__/fixtures.js';
import { waitUntil } from './__test-helpers__/agent-session-harness.js';
import { createFakeAgentRunTime } from './__test-helpers__/fake-agent-run-time.js';
import { SCREEN_CHANGE_PLANNING_TIMEOUT_MS } from './screen-change-queue.js';

const sessionId = SessionId('native-dispatch');
const response = () => buildGridResponse({ executionPlan: [] });
const input = (
  id: string,
  request = makeGridRequest(),
): AgentChartRequestInput => ({
  type: 'chart_request',
  version: AGENT_WIRE_VERSION,
  inputId: MessageId(id),
  request,
});
const utterance = (id: string) => ({
  type: 'utterance',
  version: AGENT_WIRE_VERSION,
  inputId: MessageId(id),
  text: id,
  source: 'text',
  chart: makeGridRequest(),
});
function observe(engine: Engine, options: Partial<OpenConnectionOptions> = {}) {
  const connection = engine.openConnection({
    sessionId,
    user: null,
    ...options,
  });
  const events: AgentEvent[] = [];
  connection.subscribe((event) => events.push(event));
  return { connection, events };
}
function acknowledge(
  connection: AgentConnection,
  events: AgentEvent[],
  status: AgentUiAppliedInput['status'] = 'applied',
  chart = makeGridRequest(),
) {
  const change = events.filter((event) => event.type === 'ui_change').at(-1);
  if (!change) throw new Error('Missing UI change');
  return connection.send({
    type: 'ui_applied',
    acknowledgmentId: MessageId(),
    version: AGENT_WIRE_VERSION,
    changeId: change.changeId,
    status,
    chart,
    actionOutcomes: [],
  });
}
const resized = (columns: number) =>
  makeGridRequest({
    context: {
      layoutMode: 'grid',
      chartDimensions: { columns, rows: 8 },
      updateReasons: [
        {
          type: 'chart_resize',
          previous: { columns: 12, rows: 8 },
          current: { columns, rows: 8 },
        },
      ],
    },
  });

test.each(['expires', 'throws', 'expires then throws'] as const)(
  'a native Chart planning deadline that %s during registration settles once and admits a follower',
  async (registration) => {
    const clock = createFakeAgentRunTime();
    const planner = mock(async () => ok(response()));
    let first = true;
    let staleExpiry: (() => void) | undefined;
    let cancellations = 0;
    const { connection, events } = observe(
      createEngine({ logger: silentLogger, retry: false, planner }),
      {
        scheduleTimeout(callback, delay) {
          const cancel = clock.clock.scheduleTimeout(callback, delay);
          if (delay !== SCREEN_CHANGE_PLANNING_TIMEOUT_MS) return cancel;
          if (first) {
            first = false;
            staleExpiry = callback;
            if (registration !== 'throws') clock.advance(delay);
            if (registration !== 'expires')
              throw new Error('Planning deadline registration failed.');
            return () => {
              cancellations++;
              cancel();
              callback();
            };
          }
          return cancel;
        },
      },
    );
    const code =
      registration === 'throws' ? 'internal_error' : 'planning_timeout';
    try {
      await connection.send(input('registration-failure'));
      expect(planner).not.toHaveBeenCalled();
      expect(events.filter((event) => event.type === 'finished')).toMatchObject(
        [
          {
            ok: false,
            code,
            uiSettlement: {
              inputId: 'registration-failure',
              application: { status: 'not_dispatched' },
              continuation: 'safe',
            },
          },
        ],
      );
      expect(await connection.getHistory()).toMatchObject([
        { id: 'registration-failure', uiOutcome: { failure: { code } } },
      ]);
      expect(events.filter((event) => event.type === 'ui_change')).toEqual([]);

      const follower = connection.send(input('follower'));
      staleExpiry?.();
      await waitUntil(() => events.some((event) => event.type === 'ui_change'));
      await acknowledge(connection, events);
      await follower;
      expect(planner).toHaveBeenCalledTimes(1);
      expect(events.filter((event) => event.type === 'finished')).toMatchObject(
        [
          { code, uiSettlement: { inputId: 'registration-failure' } },
          { ok: true, uiSettlement: { inputId: 'follower' } },
        ],
      );
      expect(cancellations).toBe(registration === 'expires' ? 1 : 0);
    } finally {
      connection.close();
    }
  },
);

test('a clock callback can submit an utterance without starting ahead of Chart acceptance', async () => {
  const order: string[] = [];
  const view = makeGridRequest();
  const engine = createEngine({
    logger: silentLogger,
    retry: false,
    planner: async ({ request }) => {
      const intent = request.context.updateReasons.find(
        (reason) => reason.type === 'user_intent',
      )?.intent;
      order.push(`plan:${intent}`);
      if (intent === 'second' && request.layout.type === 'grid')
        return ok({ ...response(), layout: request.layout });
      return ok(response());
    },
  });
  engine.observeDiagnostics?.(({ kind, metadata }) => {
    if (kind === 'engine.agent.run.started')
      order.push(`start:${metadata.inputId}`);
  });
  let next: Promise<void> | undefined;
  let submitFromClock = true;
  let now = 42;
  const { connection, events } = observe(engine, {
    clock: () => {
      if (submitFromClock) {
        submitFromClock = false;
        next = connection.send(utterance('second'));
      }
      return now;
    },
  });
  connection.subscribe((event) => {
    if (event.type === 'placeholder' || event.type === 'accepted')
      order.push(`${event.type}:${event.inputId}`);
  });
  try {
    const first = connection.send(input('first', view));
    await waitUntil(() => events.some((event) => event.type === 'ui_change'));
    expect(order).toEqual([
      'placeholder:first',
      'accepted:first',
      'placeholder:second',
      'accepted:second',
      'start:first',
      'plan:Show me my calendar',
    ]);
    now = 50;
    await acknowledge(connection, events);
    await first;
    await waitUntil(() => order.includes('plan:second'));
    expect(order.slice(-2)).toEqual(['start:second', 'plan:second']);
    await next;
    expect(
      events
        .filter((event) => event.type === 'finished')
        .map((event) => event.metrics.elapsedMs),
    ).toEqual([8, 8]);
  } finally {
    connection.close();
  }
});

test.each(['applied', 'failed'] as const)(
  'an utterance sent from Chart acceptance uses the observed Chart after %s',
  async (status) => {
    const planned: ChartRequest[] = [];
    const order: string[] = [];
    const engine = createEngine({
      logger: silentLogger,
      retry: false,
      planner: async ({ request }) => {
        planned.push(request);
        order.push('plan');
        if (planned.length === 1) return ok(response());
        if (request.layout.type !== 'grid') throw new Error('Expected grid');
        return ok({
          type: 'plan',
          rationale: '',
          userMessage: 'Done.',
          layout: request.layout,
          executionPlan: [],
        });
      },
    });
    engine.observeDiagnostics?.(({ kind, metadata }) => {
      if (kind === 'engine.agent.run.started')
        order.push(`start:${metadata.inputId}`);
    });
    const { connection, events } = observe(engine);
    let queued: Promise<void> | undefined;
    connection.subscribe((event) => {
      if (event.type === 'finished') order.push('finish');
      if (event.type !== 'accepted') return;
      order.push(`accepted:${event.inputId}`);
      if (event.inputId === 'chart')
        queued = connection.send({ ...utterance('queued'), source: 'voice' });
    });
    try {
      const first = connection.send(input('chart'));
      await waitUntil(() => events.some((event) => event.type === 'ui_change'));
      expect(planned).toHaveLength(1);
      const observed = resized(18);
      await acknowledge(connection, events, status, observed);
      await first;
      await queued;
      expect(order).toEqual([
        'accepted:chart',
        'accepted:queued',
        'start:chart',
        'plan',
        'finish',
        'start:queued',
        'plan',
        'finish',
      ]);
      expect(planned[1]?.context).toMatchObject({
        chartDimensions: observed.context.chartDimensions,
        updateReasons: [{ type: 'user_intent', intent: 'queued' }],
      });
      const fresh = resized(24);
      await connection.send({ ...utterance('independent'), chart: fresh });
      expect(planned).toHaveLength(3);
      expect(planned[2]?.context).toMatchObject({
        chartDimensions: fresh.context.chartDimensions,
        updateReasons: [{ type: 'user_intent', intent: 'independent' }],
      });
    } finally {
      connection.close();
    }
  },
);

const intentReasons = [
  { type: 'user_intent', id: 'native-1', intent: 'Show the calendar' },
  { type: 'user_intent', id: 'second', intent: 'Show the agenda' },
] as const satisfies readonly UpdateReason[];

test.each([false, true])(
  'native clarification preserves per-intent questions and refuses top-level clarification (top-level: %s)',
  async (topLevel) => {
    const { connection, events } = observe(
      createEngine({
        logger: silentLogger,
        retry: false,
        planner: async () =>
          topLevel
            ? ok({ type: 'needs_clarification', question: 'Which calendar?' })
            : ok({
                type: 'plan',
                rationale: '',
                layout: { positions: [] },
                executionPlan: [],
                verdicts: [
                  {
                    id: 'second',
                    status: 'needs_clarification',
                    question: 'Which agenda?',
                  },
                  {
                    id: 'native-1',
                    status: 'needs_clarification',
                    question: 'Which calendar?',
                    options: ['Work', 'Personal'],
                  },
                ],
              }),
      }),
    );
    try {
      const request = {
        ...makeGridRequest(),
        context: { ...resized(18).context, updateReasons: intentReasons },
        skipReply: true,
      };
      const sending = connection.send(input('clarification', request));
      if (topLevel) {
        await sending;
        expect(events.some((event) => event.type === 'ui_change')).toBe(false);
        expect(events.at(-1)).toMatchObject({
          type: 'finished',
          ok: false,
          code: 'ValidationError',
        });
      } else {
        await waitUntil(() =>
          events.some((event) => event.type === 'ui_change'),
        );
        expect(events.some((event) => event.type === 'message')).toBe(false);
        await acknowledge(connection, events);
        await sending;
        const reply = 'Which calendar?\nWork, Personal\n\nWhich agenda?';
        expect(
          events.filter((event) => event.type === 'message'),
        ).toMatchObject([{ delta: reply }]);
        expect(events.at(-1)).toMatchObject({
          type: 'finished',
          ok: true,
          reply,
        });
        expect(await connection.getHistory()).toMatchObject([
          { assistantMessage: reply },
        ]);
      }
    } finally {
      connection.close();
    }
  },
);

test('native diagnostics retain admitted values across reader edits and Planner normalization', async () => {
  const request = makeGridRequest({
    context: {
      ...makeGridRequest().context,
      updateReasons: [
        { ...intentReasons[0], referents: { selection: { id: 'event-2' } } },
      ],
    },
  });
  type AcceptedContent = {
    request: {
      context: {
        updateReasons: { referents: { selection: { id: string } } }[];
      };
    };
  };
  type RequestedContent = {
    goals: { goal: string; referents: { selection: { id: string } } }[];
  };
  const planned: ChartRequest[] = [];
  let normalizedSelection: string | undefined;
  const engine = createEngine({
    logger: silentLogger,
    retry: false,
    planner: async ({ request }) => {
      planned.push(structuredClone(request));
      const [reason] = request.context.updateReasons;
      if (reason?.type !== 'user_intent') throw new Error('Expected intent');
      const selection = reason.referents?.selection as { id: string };
      selection.id = selection.id.toUpperCase();
      normalizedSelection = selection.id;
      return ok(response());
    },
  });
  const retained = new Map<string, () => unknown>();
  const reread = new Map<string, unknown>();
  const secondObserver = new Map<string, unknown>();
  const accepted = 'engine.agent.input.accepted';
  const requested = 'engine.agent.screen_change.requested';
  engine.observeDiagnostics?.(({ kind }, readContent) => {
    if (!readContent || (kind !== accepted && kind !== requested)) return;
    retained.set(kind, readContent);
    if (kind === accepted) {
      const { request } = readContent() as AcceptedContent;
      request.context.updateReasons[0]!.referents.selection.id = 'changed';
    } else {
      const { goals } = readContent() as RequestedContent;
      if (goals[0]?.referents) goals[0].referents.selection.id = 'changed';
    }
    reread.set(kind, readContent());
  });
  engine.observeDiagnostics?.(({ kind }, readContent) => {
    if (kind === accepted || kind === requested)
      secondObserver.set(kind, readContent?.());
  });
  const { connection, events } = observe(engine);
  try {
    const sending = connection.send(input('diagnostic', request));
    await waitUntil(() => events.some((event) => event.type === 'ui_change'));
    await acknowledge(connection, events);
    await sending;
    const expected = new Map<string, unknown>([
      [accepted, { request }],
      [
        requested,
        {
          goals: [
            {
              goal: intentReasons[0].intent,
              referents: { selection: { id: 'event-2' } },
            },
          ],
        },
      ],
    ]);
    expect(reread).toEqual(expected);
    expect(secondObserver).toEqual(expected);
    expect(
      new Map([...retained].map(([kind, read]) => [kind, read()])),
    ).toEqual(expected);
    expect(planned).toEqual([request]);
    expect(normalizedSelection).toBe('EVENT-2');
  } finally {
    connection.close();
  }
});

test('acknowledgment diagnostics cannot edit terminal Action evidence or the next planning Chart', async () => {
  const planned: ChartRequest[] = [];
  const engine = createEngine({
    logger: silentLogger,
    retry: false,
    planner: async ({ request }) => {
      planned.push(structuredClone(request));
      if (planned.length === 1)
        return ok(
          buildGridResponse({
            executionPlan: [
              { instanceId: 'calendar-main', action: 'showWeek' },
            ],
          }),
        );
      if (request.layout.type !== 'grid') throw new Error('Expected grid');
      return ok({ ...response(), layout: request.layout });
    },
  });
  type AppliedContent = Pick<AgentUiAppliedInput, 'chart' | 'actionOutcomes'>;
  let secondRead: unknown;
  engine.observeDiagnostics?.(({ kind }, read) => {
    if (kind !== 'engine.agent.ui_change.applied') return;
    const evidence = read?.() as AppliedContent;
    Object.assign(evidence.chart.context.chartDimensions, { columns: 99 });
    evidence.actionOutcomes[0].ok = false;
  });
  engine.observeDiagnostics?.(({ kind }, read) => {
    if (kind === 'engine.agent.ui_change.applied') secondRead = read?.();
  });
  const { connection, events } = observe(engine);
  try {
    const first = connection.send(input('first'));
    await waitUntil(() => events.some((event) => event.type === 'ui_change'));
    const change = events.find((event) => event.type === 'ui_change');
    if (!change) throw new Error('Missing change');
    expect(change.response.executionPlan).toHaveLength(1);
    const earlier = connection.send(utterance('earlier'));
    const chart = resized(18);
    const id = MessageId();
    await connection.send({
      type: 'ui_applied',
      version: AGENT_WIRE_VERSION,
      acknowledgmentId: id,
      changeId: change.changeId,
      status: 'applied',
      chart,
      actionOutcomes: [{ ok: true }],
    });
    await first;
    await earlier;
    expect(secondRead).toEqual({ chart, actionOutcomes: [{ ok: true }] });
    expect(events.find((event) => event.type === 'finished')).toMatchObject({
      uiSettlement: {
        application: { acknowledgment: { id, actions: [true] } },
      },
    });
    expect(planned[1].context.chartDimensions).toEqual({
      columns: 18,
      rows: 8,
    });
  } finally {
    connection.close();
  }
});

test.each(['finished', 'settled history'] as const)(
  'an utterance submitted from %s uses its fresh Chart after earlier queued work',
  async (when) => {
    const planned: ChartRequest[] = [];
    const { connection, events } = observe(
      createEngine({
        logger: silentLogger,
        retry: false,
        planner: async ({ request }) => {
          planned.push(request);
          if (planned.length === 1) return ok(response());
          if (request.layout.type !== 'grid') throw new Error('Expected grid');
          return ok({ ...response(), layout: request.layout });
        },
      }),
    );
    let next: Promise<void> | undefined;
    connection.subscribe((event) => {
      if (
        !next &&
        (when === 'finished'
          ? event.type === 'finished'
          : event.type === 'history' &&
            event.entry.kind === 'turn' &&
            event.entry.id === 'first' &&
            event.entry.uiOutcome !== undefined)
      )
        next = connection.send({ ...utterance('fresh'), chart: resized(24) });
    });
    try {
      const first = connection.send(input('first'));
      await waitUntil(() => events.some((event) => event.type === 'ui_change'));
      const earlier = connection.send(utterance('earlier'));
      await acknowledge(connection, events, 'applied', resized(18));
      await first;
      await earlier;
      expect(next).toBeDefined();
      await next;
      expect(
        planned.map((request) => ({
          columns: request.context.chartDimensions.columns,
          intent: request.context.updateReasons.find(
            (reason) => reason.type === 'user_intent',
          )?.intent,
        })),
      ).toEqual([
        { columns: 12, intent: 'Show me my calendar' },
        { columns: 18, intent: 'earlier' },
        { columns: 24, intent: 'fresh' },
      ]);
    } finally {
      connection.close();
    }
  },
);

test.each(['timeout error', 'unknown acknowledgment canceler'] as const)(
  'native Chart uncertainty refuses reentrant admission from the %s',
  async (when) => {
    const planning = mock(async () => ok(response()));
    const engine = createEngine({
      logger: silentLogger,
      retry: false,
      planner: planning,
    });
    const ackMs = 1_234;
    let fireDeadline: (() => void) | undefined;
    let reentrant: Promise<void> | undefined;
    const { connection, events } = observe(engine, {
      acknowledgementTimeoutMs: ackMs,
      scheduleTimeout(callback, delay) {
        if (delay === ackMs) {
          fireDeadline = callback;
          return () => {
            if (when === 'unknown acknowledgment canceler')
              reentrant = connection.send(utterance('reentrant'));
          };
        }
        const timer = setTimeout(callback, delay);
        return () => clearTimeout(timer);
      },
    });
    if (when === 'timeout error')
      connection.subscribe((event) => {
        if (event.type === 'error' && event.code === 'ui_ack_timeout')
          reentrant = connection.send(utterance('reentrant'));
      });
    try {
      const first = connection.send(input('first'));
      await waitUntil(
        () =>
          fireDeadline !== undefined &&
          events.some((event) => event.type === 'ui_change'),
      );
      const queued = connection.send(utterance('earlier'));
      if (when === 'timeout error') fireDeadline!();
      else await acknowledge(connection, events, 'unknown');
      expect(reentrant).toBeDefined();
      expect(events.filter((event) => event.type === 'accepted')).toMatchObject(
        [{ inputId: 'first' }, { inputId: 'earlier' }],
      );
      expect(events).toContainEqual(
        expect.objectContaining({
          type: 'error',
          inputId: 'reentrant',
          code: 'session_stopped',
        }),
      );
      await Promise.all([first, queued, reentrant]);
      const code =
        when === 'timeout error' ? 'ui_ack_timeout' : 'ui_apply_unknown';
      expect(events.filter((event) => event.type === 'finished')).toMatchObject(
        [
          {
            reason: 'error',
            code,
            uiSettlement: {
              inputId: 'first',
              application: { status: 'unknown' },
              continuation: 'fenced',
            },
          },
          {
            reason: 'cancelled',
            code,
            uiSettlement: {
              inputId: 'earlier',
              application: { status: 'not_dispatched' },
              continuation: 'fenced',
            },
          },
        ],
      );
      expect(planning).toHaveBeenCalledTimes(1);
    } finally {
      connection.close();
    }
  },
);

test.each(['applied', 'timeout'] as const)(
  'textless resize retains its turn and settlement in live and queried history after %s',
  async (outcome) => {
    const time = install({ toFake: ['setTimeout', 'clearTimeout'] });
    const { connection, events } = observe(
      createEngine({
        logger: silentLogger,
        retry: false,
        planner: async () => ok(response()),
      }),
      { wallClock: () => 1234, acknowledgementTimeoutMs: 10 },
    );
    try {
      const sending = connection.send(input('resize', resized(18)));
      await waitUntil(() => events.some((event) => event.type === 'ui_change'));
      if (outcome === 'timeout') await time.tickAsync(10);
      else await acknowledge(connection, events);
      await sending;
      const terminal = events.find((event) => event.type === 'finished');
      const expected = {
        kind: 'turn',
        id: 'resize',
        timestamp: 1234,
        userIntent: '',
        uiOutcome: {
          settlement: terminal?.uiSettlement,
          ...(outcome === 'timeout'
            ? {
                failure: {
                  code: 'ui_ack_timeout',
                  error: 'The UI acknowledgement did not arrive.',
                },
              }
            : {}),
        },
      };
      expect(await connection.getHistory()).toContainEqual(
        expect.objectContaining(expected),
      );
      expect(
        events.filter((event) => event.type === 'history').at(-1),
      ).toMatchObject({
        type: 'history',
        entry: expected,
      });
    } finally {
      connection.close();
      time.uninstall();
    }
  },
);

const verdictCases = [
  {
    name: 'clarification then failed',
    reasons: intentReasons,
    statuses: ['needs_clarification', 'failed'],
    code: 'planning_failed',
  },
  {
    name: 'failed then planned',
    reasons: intentReasons,
    statuses: ['failed', 'planned'],
    code: 'planning_failed',
  },
  {
    name: 'planned then failed',
    reasons: intentReasons,
    statuses: ['planned', 'failed'],
    code: 'planning_failed',
  },
  {
    name: 'one failed intent',
    reasons: [intentReasons[0]],
    statuses: ['failed'],
    code: 'planning_failed',
  },
  {
    name: 'two failed verdicts still require application evidence',
    reasons: intentReasons,
    statuses: ['failed', 'failed'],
    application: 'applied',
    code: 'planning_failed',
  },
  { name: 'no verdicts', reasons: intentReasons },
  { name: 'partial verdicts', reasons: intentReasons, statuses: ['planned'] },
  {
    name: 'anonymous intents alongside a named intent',
    reasons: [
      { type: 'user_intent', intent: 'Find an event' },
      { type: 'user_intent', intent: 'Show its details' },
      intentReasons[0],
    ],
  },
  { name: 'resize only', reasons: resized(18).context.updateReasons },
  {
    name: 'known refusal of a mixed batch',
    reasons: intentReasons,
    statuses: ['failed', 'planned'],
    application: 'failed',
    code: 'ui_apply_failed',
  },
  {
    name: 'unknown application with all intents failed',
    reasons: intentReasons,
    statuses: ['failed', 'failed'],
    application: 'unknown',
    code: 'ui_apply_unknown',
  },
  {
    name: 'timeout with all intents failed',
    reasons: intentReasons,
    statuses: ['failed', 'failed'],
    application: 'timeout',
    code: 'ui_ack_timeout',
  },
] satisfies {
  name: string;
  reasons: readonly UpdateReason[];
  statuses?: readonly ('planned' | 'failed' | 'needs_clarification')[];
  application?: 'applied' | 'failed' | 'unknown' | 'timeout';
  code?: string;
}[];

test.each(verdictCases)(
  'native batch settlement: $name',
  async ({ reasons, statuses, application, code }) => {
    const time = install({ toFake: ['setTimeout', 'clearTimeout'] });
    const request: ChartRequest = {
      ...makeGridRequest(),
      skipReply: true,
      context: { ...resized(18).context, updateReasons: reasons },
    };
    const planned: PlanningInput[] = [];
    const diagnostics: DiagnosticEvent[] = [];
    const intents = request.context.updateReasons.filter(
      (reason) => reason.type === 'user_intent',
    );
    const verdicts = statuses?.map((status, index): PlannerReasonVerdict => {
      const id = intentReasons[index]!.id;
      return status === 'needs_clarification'
        ? {
            id,
            status,
            question: 'Which event?',
            options: ['Today', 'Tomorrow'],
          }
        : { id, status };
    });
    const engine = createEngine({
      logger: silentLogger,
      retry: false,
      planner: async (plan) => {
        planned.push(plan);
        if (plan.request.layout.type !== 'grid')
          throw new Error('Expected grid');
        const candidate = {
          type: 'plan' as const,
          rationale: '',
          layout: plan.request.layout,
          executionPlan: [],
        };
        return ok(
          plan.messageId === 'native'
            ? { ...candidate, verdicts }
            : { ...candidate, userMessage: 'Follower planned.' },
        );
      },
    });
    engine.observeDiagnostics?.((event) => diagnostics.push(event));
    const { connection, events } = observe(engine, {
      acknowledgementTimeoutMs: 10,
    });
    const stopped = application === 'unknown' || application === 'timeout';
    let queued: Promise<void> | undefined;
    if (application !== undefined)
      connection.subscribe((event) => {
        if (event.type === 'accepted' && event.inputId === 'native')
          queued = connection.send(utterance('follower'));
      });
    try {
      const sending = connection.send(input('native', request));
      await waitUntil(() => events.some((event) => event.type === 'ui_change'));
      expect(planned).toHaveLength(1);
      expect(planned[0]).toMatchObject({ messageId: 'native', request });
      expect(planned[0]?.request).toEqual(request);
      expect(events.filter((event) => event.type === 'finished')).toHaveLength(
        0,
      );
      const change = events.find((event) => event.type === 'ui_change');
      if (!change) throw new Error('Missing UI change');
      expect(change.response).not.toHaveProperty('verdicts');
      expect(change.response).not.toHaveProperty('userMessage');
      if (application === 'timeout') await time.tickAsync(10);
      else
        await acknowledge(
          connection,
          events,
          application ?? 'applied',
          resized(18),
        );
      await sending;
      await queued;
      const settled = diagnostics
        .filter(
          (event) =>
            event.runId === change.runId &&
            event.kind === 'engine.agent.screen_change.settled',
        )
        .map((event) => event.metadata);
      expect(settled).toHaveLength(Math.max(1, intents.length));
      expect(new Set(settled.map((result) => result.reasonId)).size).toBe(
        settled.length,
      );
      settled.forEach((result, index) => {
        const id = intents[index]?.id;
        if (id !== undefined) expect(result.reasonId).toBe(id);
        expect(result).toMatchObject({
          inputId: 'native',
          changeId: change.changeId,
          status:
            statuses?.[index] === 'needs_clarification'
              ? 'needs_clarification'
              : statuses?.[index] === 'failed' || application === 'failed'
                ? 'failed'
                : 'applied',
        });
      });
      const ending =
        code === undefined
          ? { reason: 'completed' }
          : { reason: 'error', code };
      expect(
        events.filter(
          (event) => event.type === 'finished' && event.runId === change.runId,
        ),
      ).toMatchObject([{ ok: code === undefined, ...ending }]);
      expect(events.find((event) => event.type === 'finished')).toMatchObject({
        uiSettlement: {
          goals: (verdicts ?? []).map((verdict) => ({ verdict })),
        },
      });
      if (application === 'applied') {
        expect(
          events.filter(
            (event) =>
              event.type === 'ui_change' && event.runId === change.runId,
          ),
        ).toHaveLength(1);
        expect(
          events.find(
            (event) =>
              event.type === 'finished' && event.runId === change.runId,
          ),
        ).toMatchObject({
          uiSettlement: {
            application: {
              status: 'applied',
              changeId: change.changeId,
              acknowledgment: { id: expect.any(String), actions: [] },
            },
            continuation: 'safe',
          },
        });
      }
      expect(
        diagnostics.filter(
          (event) =>
            event.runId === change.runId &&
            event.kind === 'engine.agent.run.finished',
        ),
      ).toMatchObject([{ metadata: ending }]);
      expect(
        events.some(
          (event) => event.type === 'message' && event.runId === change.runId,
        ),
      ).toBe(false);
      const history = (await connection.getHistory()).filter(
        (entry) => entry.id === 'native',
      );
      if (intents[0] === undefined)
        expect(history).toMatchObject([{ userIntent: '' }]);
      else {
        expect(history).toMatchObject([{ userIntent: intents[0].intent }]);
        expect(history[0]).not.toHaveProperty('assistantMessage');
      }
      if (stopped) {
        expect(
          events.filter((event) => event.type === 'finished').at(-1),
        ).toMatchObject({ reason: 'cancelled', code });
        await acknowledge(connection, events);
        expect(events.at(-1)).toMatchObject({
          type: 'error',
          code: 'unknown_change',
        });
        await connection.send(input('fresh'));
        expect(events.slice(-2)).toMatchObject([
          { type: 'error', code: 'session_stopped', inputId: 'fresh' },
          {
            type: 'refused',
            code: 'session_stopped',
            inputId: 'fresh',
            continuation: 'fenced',
          },
        ]);
        await connection.send({ ...utterance('fresh-voice'), source: 'voice' });
        expect(events.at(-1)).toMatchObject({
          type: 'error',
          code: 'session_stopped',
        });
      }
      expect(events.filter((event) => event.type === 'ui_change')).toHaveLength(
        1,
      );
      const followerPlanned =
        application === 'failed' || application === 'applied';
      expect(planned).toHaveLength(followerPlanned ? 2 : 1);
      if (followerPlanned)
        expect(planned[1]?.request.context.updateReasons).toMatchObject([
          { type: 'user_intent', intent: 'follower' },
        ]);
    } finally {
      connection.close();
      time.uninstall();
    }
  },
);

test.each(['applied', 'failed'] as const)(
  'the next dispatch owns its full planning request after %s evidence captures an older Chart',
  async (status) => {
    const planned: PlanningInput[] = [];
    const { connection, events } = observe(
      createEngine({
        logger: silentLogger,
        retry: false,
        planner: async (plan) => {
          planned.push(plan);
          if (plan.request.layout.type === 'grid') return ok(response());
          return ok({
            type: 'plan',
            userMessage: 'Current Chart',
            rationale: '',
            executionPlan: [],
            layout: plan.request.layout,
          });
        },
      }),
    );
    try {
      const first = connection.send(input('first'));
      await waitUntil(() => events.some((e) => e.type === 'ui_change'));
      await acknowledge(connection, events, status, resized(18));
      await first;
      const fresh: ChartRequest = {
        ...makeTilingRequest(),
        context: {
          ...resized(24).context,
          layoutMode: 'tiling',
          updateReasons: [
            {
              type: 'user_intent',
              id: 'r1',
              intent: 'open the selection',
              referents: { selected: 'event-2' },
            },
          ],
        },
        skipReply: true,
      };
      void connection.send(input('next', fresh));
      await waitUntil(
        () =>
          planned.length === 2 &&
          events.filter((e) => e.type === 'ui_change').length === 2,
      );
      expect(planned).toHaveLength(2);
      expect(planned[1]?.request).toEqual(fresh);
      expect(events.filter((event) => event.type === 'ui_change')).toHaveLength(
        2,
      );
    } finally {
      connection.close();
    }
  },
);

test('admission detaches a dispatch snapshot before user callbacks can mutate its source', async () => {
  const prop = { selection: { id: 'original' } };
  const defaultValue = { selection: { id: 'default' } };
  const candidate = { selection: { id: 'candidate' } };
  const request = {
    ...resized(18),
    context: {
      ...resized(18).context,
      chartDimensions: { columns: 18, rows: 8 },
    },
    vessels: makeGridRequest().vessels.map((vessel) => ({
      ...vessel,
      variants: Object.fromEntries(
        Object.entries(vessel.variants).map(([name, variant]) => [
          name,
          {
            ...variant,
            props: { ...variant.props, nested: prop },
            actions: variant.actions.map((action) => ({
              ...action,
              parameters: [
                {
                  name: 'selection',
                  description: 'Selected event',
                  type: 'object' as const,
                  defaultValue,
                  enum: [candidate],
                },
              ],
            })),
          },
        ]),
      ),
    })),
  };
  const captured = structuredClone(request);
  const planned: PlanningInput[] = [];
  const { connection } = observe(
    createEngine({
      logger: silentLogger,
      retry: false,
      planner: async (plan) => {
        planned.push(plan);
        return ok(response());
      },
    }),
  );
  connection.subscribe((event) => {
    if (event.type !== 'accepted') return;
    request.context.chartDimensions.columns = 99;
    prop.selection.id = 'changed';
    defaultValue.selection.id = 'changed';
    candidate.selection.id = 'changed';
  });
  try {
    void connection.send(input('captured', request));
    await waitUntil(() => planned.length === 1);
    expect(request.context.chartDimensions.columns).toBe(99);
    expect(planned[0]?.request).toEqual(captured);
  } finally {
    connection.close();
  }
});

test.each(['invalid_input', 'unknown_change'] as const)(
  'dispatch from an idle %s callback starts after ordered delivery',
  async (code) => {
    const planner = mock(async () => ok(response()));
    const { connection, events } = observe(
      createEngine({ logger: silentLogger, retry: false, planner }),
    );
    let dispatched: Promise<void> | undefined;
    const secondObserver: string[] = [];
    connection.subscribe((event) => {
      if (event.type === 'error' && event.code === code)
        dispatched = connection.send(input('reentrant'));
    });
    connection.subscribe((event) => secondObserver.push(event.type));
    try {
      await connection.send(
        code === 'invalid_input'
          ? {}
          : {
              type: 'ui_applied',
              acknowledgmentId: MessageId(),
              version: AGENT_WIRE_VERSION,
              changeId: 'missing',
              status: 'applied',
              chart: makeGridRequest(),
              actionOutcomes: [],
            },
      );
      expect(secondObserver.slice(0, 3)).toEqual([
        'error',
        'placeholder',
        'accepted',
      ]);
      await waitUntil(() => events.some((e) => e.type === 'ui_change'));
      expect(planner).toHaveBeenCalledTimes(1);
      await acknowledge(connection, events);
      await dispatched;
      void connection.send(input('next'));
      await waitUntil(() => planner.mock.calls.length === 2);
      expect(planner).toHaveBeenCalledTimes(2);
    } finally {
      connection.close();
    }
  },
);

test('a dispatch that cannot detach its snapshot reserves no ID or planning slot', async () => {
  const planner = mock(async () => ok(response()));
  const { connection, events } = observe(
    createEngine({ logger: silentLogger, retry: false, planner }),
  );
  const request = makeGridRequest();
  const vessels = request.vessels.map((vessel) => ({
    ...vessel,
    variants: Object.fromEntries(
      Object.entries(vessel.variants).map(([name, variant]) => [
        name,
        {
          ...variant,
          props: { callback: () => undefined },
        },
      ]),
    ),
  }));
  try {
    await connection.send(input('same', { ...request, vessels }));
    expect(events).toEqual([
      expect.objectContaining({
        type: 'error',
        inputId: 'same',
        code: 'invalid_input',
      }),
    ]);
    expect(planner).not.toHaveBeenCalled();
    void connection.send(input('same'));
    await waitUntil(() => planner.mock.calls.length === 1);
    expect(planner).toHaveBeenCalledTimes(1);
  } finally {
    connection.close();
  }
});

const resizeReason: UpdateReason = {
  type: 'chart_resize',
  previous: { columns: 12, rows: 8 },
  current: { columns: 18, rows: 8 },
};
const mutationReason: UpdateReason = {
  type: 'vessel_mutation',
  instanceId: InstanceId('calendar-main'),
  changes: 'Event added',
};
test.each([
  [resizeReason],
  [mutationReason],
  [
    resizeReason,
    mutationReason,
    { type: 'user_intent', intent: 'Show the event' },
  ],
] satisfies UpdateReason[][])(
  'automatic and mixed updates reach planning without fabricated intent: %j',
  async (...reasons) => {
    const planned: PlanningInput[] = [];
    const request = makeGridRequest({
      context: {
        layoutMode: 'grid',
        chartDimensions: { columns: 18, rows: 8 },
        updateReasons: reasons,
      },
    });
    const { connection, events } = observe(
      createEngine({
        logger: silentLogger,
        retry: false,
        planner: async (plan) => {
          planned.push(plan);
          return ok(response());
        },
      }),
    );
    try {
      const sending = connection.send(input('updates', request));
      await waitUntil(() => events.some((e) => e.type === 'ui_change'));
      expect(planned[0]?.request).toEqual(request);
      expect(events.some((event) => event.type === 'finished')).toBe(false);
      await acknowledge(connection, events);
      await sending;
      expect(events.at(-1)).toMatchObject({ type: 'finished', ok: true });
    } finally {
      connection.close();
    }
  },
);

test.each(['utterance', 'chart_request'] as const)(
  'dispatch cannot queue a stale snapshot behind a planning %s',
  async (kind) => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const store = createInMemoryStore();
    const lookup = mock(store.getResponseById);
    const planned: PlanningInput[] = [];
    const { connection, events } = observe(
      createEngine({
        logger: silentLogger,
        retry: false,
        history: { store: { ...store, getResponseById: lookup } },
        planner: async (plan) => {
          planned.push(plan);
          entered.resolve();
          if (planned.length === 1) await release.promise;
          return ok(response());
        },
      }),
    );
    try {
      const first = connection.send(
        kind === 'utterance'
          ? {
              ...utterance('first'),
              chart: makeGridRequest({
                layout: { type: 'grid', positions: [] },
              }),
            }
          : input('first'),
      );
      await entered.promise;
      await connection.send(input('next', resized(18)));
      expect(events.slice(-2)).toMatchObject([
        { type: 'error', code: 'connection_busy', inputId: 'next' },
        {
          type: 'refused',
          code: 'connection_busy',
          inputId: 'next',
          continuation: 'safe',
        },
      ]);
      expect(events.filter((event) => event.type === 'accepted')).toHaveLength(
        1,
      );
      expect(planned).toHaveLength(1);
      expect(await store.get(sessionId)).toEqual([]);
      release.resolve();
      await waitUntil(() => events.some((e) => e.type === 'ui_change'));
      await connection.send(input('next', resized(20)));
      expect(events.at(-1)).toMatchObject({
        type: 'refused',
        code: 'connection_busy',
        continuation: 'safe',
      });
      await acknowledge(connection, events);
      await first;
      expect(planned).toHaveLength(1);
      const fresh = resized(24);
      void connection.send(input('next', fresh));
      await waitUntil(
        () =>
          planned.length === 2 &&
          events.filter((e) => e.type === 'ui_change').length === 2,
      );
      expect(planned[1]?.request).toEqual(fresh);
      expect(planned[1]?.history).toEqual([]);
      expect(
        (await store.get(sessionId)).map((entry) => entry.input.id),
      ).toEqual([]);
      expect(lookup).not.toHaveBeenCalled();
    } finally {
      release.resolve();
      connection.close();
    }
  },
);

test('reentrant finishing callbacks cannot bypass accepted FIFO work with a dispatch snapshot', async () => {
  const planned: string[] = [];
  const attempts: Promise<void>[] = [];
  const { connection, events } = observe(
    createEngine({
      logger: silentLogger,
      retry: false,
      planner: async (plan) => {
        planned.push(
          plan.request.context.updateReasons.find(
            (r) => r.type === 'user_intent',
          )?.intent === 'queued'
            ? 'queued'
            : plan.messageId,
        );
        return ok(response());
      },
    }),
  );
  connection.subscribe((event) => {
    if (event.type === 'message' || event.type === 'finished')
      attempts.push(connection.send(input('reentrant')));
  });
  try {
    const first = connection.send(input('first'));
    await waitUntil(() => events.some((e) => e.type === 'ui_change'));
    const queued = connection.send(utterance('queued'));
    await acknowledge(connection, events);
    await first;
    await queued;
    await Promise.all(attempts);
    expect(planned).toEqual(['first', 'queued']);
    expect(events.filter((e) => e.type === 'error').map((e) => e.code)).toEqual(
      Array(4).fill('connection_busy'),
    );
    void connection.send(input('reentrant', resized(24)));
    await waitUntil(() => planned.length === 3);
    expect(planned).toEqual(['first', 'queued', 'reentrant']);
  } finally {
    connection.close();
  }
});

test('invalid dispatches reserve no ID and accepted IDs deduplicate across native input kinds', async () => {
  const planner = mock(async () => ok(response()));
  const { connection, events } = observe(
    createEngine({ logger: silentLogger, retry: false, planner }),
  );
  try {
    await connection.send({
      ...input('same'),
      request: {
        ...makeGridRequest(),
        layout: { type: 'tiling', tree: [], instances: [] },
      },
    });
    expect(events.at(-1)).toMatchObject({
      type: 'error',
      inputId: 'same',
      code: 'invalid_input',
    });
    expect(planner).not.toHaveBeenCalled();
    const first = connection.send(input('same'));
    await waitUntil(() => events.some((e) => e.type === 'ui_change'));
    const count = events.length;
    await connection.send(input('same', resized(24)));
    await connection.send(utterance('same'));
    expect(events).toHaveLength(count);
    expect(planner).toHaveBeenCalledTimes(1);
    await acknowledge(connection, events);
    await first;
    await connection.send(input('same'));
    expect(planner).toHaveBeenCalledTimes(1);
  } finally {
    connection.close();
  }
});

test.each([true, false, undefined])(
  'dispatch permits replyless outcomes only with explicit skipReply: %s',
  async (skipReply) => {
    const requests: ChartRequest[] = [];
    const { connection, events } = observe(
      createEngine({
        logger: silentLogger,
        retry: false,
        planner: async (plan) => {
          requests.push(plan.request);
          return ok({
            type: 'plan',
            rationale: '',
            executionPlan: [],
            layout: { positions: [] },
          });
        },
      }),
    );
    try {
      const sending = connection.send(
        input('replyless', { ...makeGridRequest(), skipReply }),
      );
      await waitUntil(() =>
        events.some((e) => e.type === 'ui_change' || e.type === 'finished'),
      );
      expect(requests[0]?.skipReply).toBe(skipReply);
      if (skipReply === true) {
        expect(events.at(-1)).toMatchObject({ type: 'ui_change' });
        expect(events.some((event) => event.type === 'finished')).toBe(false);
        await acknowledge(connection, events);
        await sending;
        expect(events.at(-1)).toMatchObject({ type: 'finished', ok: true });
        expect(events.at(-1)).not.toHaveProperty('reply');
        expect(events.some((event) => event.type === 'message')).toBe(false);
      } else {
        expect(events.at(-1)).toMatchObject({
          type: 'finished',
          ok: false,
          code: 'ValidationError',
        });
        expect(events.some((event) => event.type === 'ui_change')).toBe(false);
      }
    } finally {
      connection.close();
    }
  },
);

test.each(['unknown', 'timeout'] as const)(
  'a fresh dispatch cannot restart native admission after %s',
  async (ending) => {
    const time = install({ toFake: ['setTimeout', 'clearTimeout'] });
    const planner = mock(async () => ok(response()));
    const { connection, events } = observe(
      createEngine({ logger: silentLogger, retry: false, planner }),
      { acknowledgementTimeoutMs: 10 },
    );
    try {
      const first = connection.send(input('first'));
      await waitUntil(() => events.some((e) => e.type === 'ui_change'));
      const queued = connection.send(utterance('queued'));
      if (ending === 'unknown')
        await acknowledge(connection, events, 'unknown');
      else await time.tickAsync(10);
      await first;
      await queued;
      await connection.send(input('fresh', resized(24)));
      expect(events.at(-1)).toMatchObject({
        type: 'refused',
        inputId: 'fresh',
        code: 'session_stopped',
        continuation: 'fenced',
      });
      await acknowledge(connection, events);
      expect(events.at(-1)).toMatchObject({
        type: 'error',
        code: 'unknown_change',
      });
      expect(planner).toHaveBeenCalledTimes(1);
      expect(
        events
          .filter((event) => event.type === 'finished')
          .map((event) => event.reason),
      ).toEqual(['error', 'cancelled']);
    } finally {
      connection.close();
      time.uninstall();
    }
  },
);
