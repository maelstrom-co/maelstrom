import { describe, expect, test } from 'bun:test';

import { z } from 'zod';

import { ActionName } from './action-name.js';
import { CallId, ChangeId, RunId } from './agent-ids.js';
import {
  AGENT_WIRE_VERSION,
  type AgentEvent,
  AgentEventSchema,
  type AgentFinishReason,
  type AgentInput,
  AgentInputSchema,
} from './agent-wire.js';
import {
  AgentEventMessage,
  AgentInputMessage,
  decodeClientEnvelope,
  decodeServerEnvelope,
  encodeEnvelope,
} from './envelope.js';
import { InstanceId } from './instance.js';
import { MessageId } from './message.js';
import type { ChartRequest } from './request.js';
import type { MaelstromResponse } from './response.js';
import { ok } from './result.js';
import { SessionId } from './session.js';

const chart = (): ChartRequest => ({
  type: 'chart_request',
  context: {
    updateReasons: [{ type: 'user_intent', intent: 'show calendar' }],
    chartDimensions: { rows: 12, columns: 16 },
    layoutMode: 'grid',
  },
  instances: [],
  vessels: [],
  layout: { type: 'grid', positions: [] },
});

const response = (): MaelstromResponse => ({
  type: 'maelstrom_response',
  requestId: MessageId('req-1'),
  userMessage: 'done',
  rationale: 'because',
  executionPlan: [
    { instanceId: InstanceId('calendar-main'), action: ActionName('open') },
  ],
  layout: {
    type: 'grid',
    positions: [
      {
        instanceId: InstanceId('calendar-main'),
        position: { row: 0, column: 0 },
        size: { width: 4, height: 3 },
      },
    ],
  },
});

/**
 * One fixture per member. Keyed by the union discriminator, so adding a member
 * to either union without a fixture fails typecheck here.
 */
const inputFixtures: {
  [K in AgentInput['type']]: Extract<AgentInput, { type: K }>;
} = {
  utterance: {
    type: 'utterance',
    version: AGENT_WIRE_VERSION,
    inputId: MessageId('in-1'),
    text: 'show my calendar',
    chart: chart(),
    source: 'voice',
  },
  chart_request: {
    type: 'chart_request',
    version: AGENT_WIRE_VERSION,
    inputId: MessageId('request-1'),
    request: chart(),
  },
  ui_applied: {
    type: 'ui_applied',
    acknowledgmentId: MessageId('ack-1'),
    version: AGENT_WIRE_VERSION,
    changeId: ChangeId('change-1'),
    status: 'unknown',
    chart: chart(),
    actionOutcomes: [
      { ok: true },
      { ok: false, error: 'Instance not mounted' },
    ],
  },
};

const eventFixtures: {
  [K in AgentEvent['type']]: Extract<AgentEvent, { type: K }>;
} = {
  placeholder: {
    type: 'placeholder',
    version: AGENT_WIRE_VERSION,
    inputId: MessageId('in-1'),
    text: 'One moment',
  },
  accepted: {
    type: 'accepted',
    version: AGENT_WIRE_VERSION,
    inputId: MessageId('in-1'),
    runId: RunId('run-1'),
    disposition: 'agent',
    ack: 'On it',
  },
  message: {
    type: 'message',
    version: AGENT_WIRE_VERSION,
    runId: RunId('run-1'),
    turnId: 'turn-1',
    delta: 'Here is ',
  },
  ui_change: {
    type: 'ui_change',
    version: AGENT_WIRE_VERSION,
    runId: RunId('run-1'),
    changeId: ChangeId('change-1'),
    response: response(),
  },
  finished: {
    type: 'finished',
    version: AGENT_WIRE_VERSION,
    runId: RunId('run-1'),
    ok: true,
    reason: 'completed',
    reply: 'Here is your calendar.',
    metrics: {
      turns: 2,
      toolCalls: { requested: 2, admitted: 1 },
      elapsedMs: 1250,
      inputTokens: 900,
      outputTokens: 120,
    },
  },
  error: {
    type: 'error',
    version: AGENT_WIRE_VERSION,
    changeId: ChangeId('change-1'),
    error: 'unknown changeId',
  },
  refused: {
    type: 'refused',
    version: AGENT_WIRE_VERSION,
    inputId: MessageId('in-2'),
    code: 'connection_busy',
    error: 'Wait for pending work.',
    continuation: 'safe',
  },
  started: {
    type: 'started',
    version: AGENT_WIRE_VERSION,
    runId: RunId('run-1'),
  },
  tool_call: {
    type: 'tool_call',
    version: AGENT_WIRE_VERSION,
    runId: RunId('run-1'),
    turnId: 'turn-1',
    callId: CallId('call-1'),
    name: 'find_vessel',
  },
  tool_result: {
    type: 'tool_result',
    version: AGENT_WIRE_VERSION,
    runId: RunId('run-1'),
    turnId: 'turn-1',
    callId: CallId('call-1'),
    name: 'find_vessel',
    ok: true,
    summary: 'Found 2 vessels',
  },
  history: {
    type: 'history',
    version: AGENT_WIRE_VERSION,
    entry: {
      kind: 'turn',
      id: MessageId('msg-1'),
      sessionId: SessionId('session-1'),
      timestamp: 1_700_000_000_000,
      userIntent: 'show calendar',
      assistantMessage: 'Here is your calendar.',
    },
  },
};

const discriminatorsOf = (schema: {
  options: readonly { shape: { type: { value: unknown } } }[];
}): string[] => schema.options.map((o) => String(o.shape.type.value)).sort();

const roundTrip = (
  schema: { parse: (v: unknown) => unknown },
  value: unknown,
) => schema.parse(JSON.parse(JSON.stringify(value)));

describe('AGENT_WIRE_VERSION', () => {
  test('uses version 3 for client-dispatched Chart requests', () => {
    expect(AGENT_WIRE_VERSION).toBe(4);
  });
});

describe('agent wire drift guard', () => {
  test('AgentInput schema members match the fixture keys exactly', () => {
    expect(discriminatorsOf(AgentInputSchema)).toEqual(
      Object.keys(inputFixtures).sort(),
    );
  });

  test('AgentEvent schema members match the fixture keys exactly', () => {
    expect(discriminatorsOf(AgentEventSchema)).toEqual(
      Object.keys(eventFixtures).sort(),
    );
  });
});

describe('AgentInput round-trip', () => {
  for (const [type, fixture] of Object.entries(inputFixtures)) {
    test(type, () => {
      expect(roundTrip(AgentInputSchema, fixture)).toEqual(fixture);
    });
  }

  test('utterance accepts both sources', () => {
    for (const source of ['text', 'voice'] as const) {
      const value = { ...inputFixtures.utterance, source };
      expect(roundTrip(AgentInputSchema, value)).toEqual(value);
    }
  });

  test('ui_applied carries the Chart state and per-Action outcomes in order', () => {
    const parsed = AgentInputSchema.parse(inputFixtures.ui_applied);
    if (parsed.type !== 'ui_applied') throw new Error('expected ui_applied');
    expect(parsed.chart).toEqual(chart());
    expect(parsed.actionOutcomes).toEqual([
      { ok: true },
      { ok: false, error: 'Instance not mounted' },
    ]);
  });

  test('an action outcome carries only ok and an optional error and strips a legacy actionIndex', () => {
    const actionOutcomes = [
      { ok: true },
      { ok: false, error: 'Instance not mounted' },
    ];
    const value = { ...inputFixtures.ui_applied, actionOutcomes };
    expect(roundTrip(AgentInputSchema, value)).toEqual(value);

    const legacy = {
      ...inputFixtures.ui_applied,
      actionOutcomes: actionOutcomes.map((outcome, actionIndex) => ({
        actionIndex,
        ...outcome,
      })),
    };
    expect(roundTrip(AgentInputSchema, legacy)).toEqual(value);
  });

  test('ui_applied carries the batch status and rejects one outside applied, failed and unknown', () => {
    for (const status of ['applied', 'failed', 'unknown']) {
      const value = { ...inputFixtures.ui_applied, status, actionOutcomes: [] };
      expect(roundTrip(AgentInputSchema, value)).toEqual(value);
    }
    expect(roundTrip(AgentInputSchema, inputFixtures.ui_applied)).toEqual(
      inputFixtures.ui_applied,
    );
    expect(
      AgentInputSchema.safeParse({
        ...inputFixtures.ui_applied,
        status: 'partial',
      }).success,
    ).toBe(false);
  });

  test('rejects an unknown source', () => {
    const value = { ...inputFixtures.utterance, source: 'telepathy' };
    expect(AgentInputSchema.safeParse(value).success).toBe(false);
  });
});

describe('AgentEvent round-trip', () => {
  for (const [type, fixture] of Object.entries(eventFixtures)) {
    test(type, () => {
      expect(roundTrip(AgentEventSchema, fixture)).toEqual(fixture);
    });
  }

  test('history carries a turn without a reply and an injection', () => {
    const turn = {
      ...eventFixtures.history,
      entry: {
        kind: 'turn',
        id: MessageId('msg-2'),
        sessionId: SessionId('session-1'),
        timestamp: 1_700_000_000_000,
        userIntent: 'find my order',
      },
    };
    expect(roundTrip(AgentEventSchema, turn)).toEqual(turn);
    const injection = {
      ...eventFixtures.history,
      entry: {
        kind: 'injection',
        id: MessageId('msg-3'),
        sessionId: SessionId('session-1'),
        timestamp: 1_700_000_000_000,
        content: 'Welcome back.',
      },
    };
    expect(roundTrip(AgentEventSchema, injection)).toEqual(injection);
  });

  test('history rejects a malformed entry', () => {
    const value = {
      ...eventFixtures.history,
      entry: { kind: 'turn', id: MessageId('msg-1') },
    };
    expect(AgentEventSchema.safeParse(value).success).toBe(false);
  });

  test('finished round-trips with each of the five reasons', () => {
    const reasons: AgentFinishReason[] = [
      'completed',
      'waiting',
      'cancelled',
      'budget',
      'error',
    ];
    for (const reason of reasons) {
      const failed = reason === 'error' || reason === 'budget';
      const value = {
        ...eventFixtures.finished,
        ok: reason === 'completed' || reason === 'waiting',
        reason,
        ...(failed ? { error: 'model failed', code: 'model_error' } : {}),
      };
      expect(roundTrip(AgentEventSchema, value)).toEqual(value);
    }
  });

  test.each(['error', 'cancelled', 'completed'] as const)(
    'finished round-trips without a reply when the reason is %s',
    (reason) => {
      const { reply: _omit, ...replyless } = eventFixtures.finished;
      const value = {
        ...replyless,
        ok: reason === 'completed',
        reason,
        ...(reason === 'error'
          ? { error: 'model failed', code: 'model_error' }
          : {}),
      };
      const decoded = roundTrip(AgentEventSchema, value);
      expect(decoded).toEqual(value);
      expect('reply' in (decoded as object)).toBe(false);

      const frame = AgentEventMessage({
        sessionId: SessionId('s-1'),
        id: MessageId(`frame-replyless-${reason}`),
        event: value,
      });
      expect(decodeServerEnvelope(encodeEnvelope(frame))).toEqual(ok(frame));
    },
  );

  test.each(['Here is your calendar.', ''])(
    'finished still decodes a reply of %j',
    (reply) => {
      const value = { ...eventFixtures.finished, reply };
      expect(roundTrip(AgentEventSchema, value)).toEqual(value);
    },
  );

  test('finished round-trips screenUnconfirmed and still decodes without it', () => {
    const value = { ...eventFixtures.finished, screenUnconfirmed: true };
    expect(roundTrip(AgentEventSchema, value)).toEqual(value);
    const decoded = roundTrip(AgentEventSchema, eventFixtures.finished);
    expect(decoded).toEqual(eventFixtures.finished);
    expect('screenUnconfirmed' in (decoded as object)).toBe(false);
  });

  test('finished rejects a screenUnconfirmed flag that is not true', () => {
    const result = AgentEventSchema.safeParse({
      ...eventFixtures.finished,
      screenUnconfirmed: false,
    });
    expect(result.success).toBe(false);
    if (!result.success)
      expect(result.error.issues[0]?.path).toEqual(['screenUnconfirmed']);
  });

  test('only a successful fenced UI no-op can report an unconfirmed screen', () => {
    const unconfirmed = {
      ...eventFixtures.finished,
      screenUnconfirmed: true,
      uiSettlement: {
        inputId: MessageId('unconfirmed-input'),
        application: { status: 'not_dispatched' },
        goals: [],
        continuation: 'fenced',
      },
    } as const;
    expect(roundTrip(AgentEventSchema, unconfirmed)).toEqual(unconfirmed);
    for (const continuation of ['fenced', 'safe'] as const)
      expect(
        AgentEventSchema.safeParse({
          ...unconfirmed,
          ok: false,
          reason: 'error',
          uiSettlement: { ...unconfirmed.uiSettlement, continuation },
        }).success,
      ).toBe(false);
  });

  test('a refusal must explicitly permit or fence later Chart requests', () => {
    const { continuation, ...refusal } = eventFixtures.refused;
    expect(AgentEventSchema.safeParse(refusal).success).toBe(false);
    expect(roundTrip(AgentEventSchema, { ...refusal, continuation })).toEqual(
      eventFixtures.refused,
    );
    const fenced = { ...refusal, continuation: 'fenced' } as const;
    expect(roundTrip(AgentEventSchema, fenced)).toEqual(fenced);
  });

  test('ui_change round-trips a response without userMessage', () => {
    const { userMessage: _omit, ...replyless } = response();
    const value = { ...eventFixtures.ui_change, response: replyless };
    const decoded = roundTrip(AgentEventSchema, value);
    expect(decoded).toEqual(value);
    expect('userMessage' in (decoded as typeof value).response).toBe(false);

    const frame = AgentEventMessage({
      sessionId: SessionId('s-1'),
      id: MessageId('frame-replyless-ui-change'),
      event: value,
    });
    expect(decodeServerEnvelope(encodeEnvelope(frame))).toEqual(ok(frame));
  });

  test('ui_change still decodes a response with an empty userMessage', () => {
    const value = {
      ...eventFixtures.ui_change,
      response: { ...response(), userMessage: '' },
    };
    expect(roundTrip(AgentEventSchema, value)).toEqual(value);
  });

  test('finished rejects an ok flag that contradicts the reason', () => {
    for (const value of [
      { ...eventFixtures.finished, ok: true, reason: 'error' },
      { ...eventFixtures.finished, ok: false, reason: 'completed' },
    ]) {
      const result = AgentEventSchema.safeParse(value);
      expect(result.success).toBe(false);
      if (!result.success) expect(result.error.issues[0]?.path).toEqual(['ok']);
    }
  });

  test('accepted round-trips with each disposition', () => {
    for (const disposition of [
      'ui_only',
      'agent',
      'amend',
      'independent',
      'answer',
      'supersede',
      'noise',
    ] as const) {
      const runId = disposition === 'noise' ? null : RunId('run-1');
      const value = { ...eventFixtures.accepted, disposition, runId };
      expect(roundTrip(AgentEventSchema, value)).toEqual(value);
    }
  });

  test('accepted rejects a null runId for a disposition that starts a run', () => {
    const result = AgentEventSchema.safeParse({
      ...eventFixtures.accepted,
      disposition: 'agent',
      runId: null,
    });
    expect(result.success).toBe(false);
    if (!result.success)
      expect(result.error.issues[0]?.path).toEqual(['runId']);
  });

  test('accepted rejects a runId for a disposition that starts no run', () => {
    const result = AgentEventSchema.safeParse({
      ...eventFixtures.accepted,
      disposition: 'noise',
      runId: RunId('run-1'),
    });
    expect(result.success).toBe(false);
    if (!result.success)
      expect(result.error.issues[0]?.path).toEqual(['runId']);
  });

  test('accepted rejects a missing runId', () => {
    const { runId: _omit, ...withoutRunId } = eventFixtures.accepted;
    const result = AgentEventSchema.safeParse(withoutRunId);
    expect(result.success).toBe(false);
    if (!result.success)
      expect(result.error.issues[0]?.path).toEqual(['runId']);
  });

  test('rejects empty or missing member ids', () => {
    const { runId: _omit, ...uiChangeWithoutRunId } = eventFixtures.ui_change;
    const rows: [
      typeof AgentEventSchema | typeof AgentInputSchema,
      unknown,
      string[],
    ][] = [
      [AgentEventSchema, { ...eventFixtures.message, turnId: '' }, ['turnId']],
      [AgentEventSchema, { ...eventFixtures.finished, runId: '' }, ['runId']],
      [
        AgentEventSchema,
        { ...eventFixtures.ui_change, changeId: '  ' },
        ['changeId'],
      ],
      [AgentEventSchema, uiChangeWithoutRunId, ['runId']],
      [
        AgentEventSchema,
        { ...eventFixtures.error, changeId: '  ' },
        ['changeId'],
      ],
      [
        AgentInputSchema,
        { ...inputFixtures.ui_applied, changeId: '  ' },
        ['changeId'],
      ],
    ];
    for (const [schema, value, path] of rows) {
      const result = schema.safeParse(value);
      expect(result.success).toBe(false);
      if (!result.success) expect(result.error.issues[0]?.path).toEqual(path);
    }
  });

  test('ui_change accepts a null runId for changes outside an Agent Run', () => {
    const value = { ...eventFixtures.ui_change, runId: null };
    expect(roundTrip(AgentEventSchema, value)).toEqual(value);
  });

  test('error round-trips without an inputId and with a code', () => {
    const value: AgentEvent = {
      type: 'error',
      version: AGENT_WIRE_VERSION,
      error: 'token refresh refused',
      code: 'token_refused',
    };
    expect(roundTrip(AgentEventSchema, value)).toEqual(value);
  });

  test('error round-trips correlated to an input or to a UI change', () => {
    for (const correlation of [
      { inputId: MessageId('in-1') },
      { changeId: ChangeId('change-1') },
    ]) {
      const value: AgentEvent = {
        type: 'error',
        version: AGENT_WIRE_VERSION,
        ...correlation,
        error: 'rejected',
        code: 'rejected_input',
      };
      expect(roundTrip(AgentEventSchema, value)).toEqual(value);
    }
  });

  test('error round-trips with a runId alongside a changeId and a code', () => {
    const value: AgentEvent = {
      type: 'error',
      version: AGENT_WIRE_VERSION,
      runId: RunId('run-1'),
      changeId: ChangeId('change-1'),
      error: 'show failed',
      code: 'planning_timeout',
    };
    expect(roundTrip(AgentEventSchema, value)).toEqual(value);
  });

  test('error with a runId still strips an unknown field', () => {
    const value = {
      ...eventFixtures.error,
      runId: RunId('run-1'),
    };
    const result = AgentEventSchema.safeParse({ ...value, futureField: 'x' });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data).toEqual(value);
  });

  test('error rejects an empty runId', () => {
    const result = AgentEventSchema.safeParse({
      ...eventFixtures.error,
      runId: '',
    });
    expect(result.success).toBe(false);
  });

  test('tool_call and tool_result reject an empty or whitespace callId or name and an empty turnId', () => {
    for (const fixture of [
      eventFixtures.tool_call,
      eventFixtures.tool_result,
    ]) {
      for (const [field, bad] of [
        ['callId', ''],
        ['callId', '  '],
        ['turnId', ''],
        ['name', ''],
        ['name', '  '],
      ] as const) {
        const result = AgentEventSchema.safeParse({ ...fixture, [field]: bad });
        expect(result.success).toBe(false);
        if (!result.success)
          expect(result.error.issues[0]?.path).toEqual([field]);
      }
    }
  });

  test('tool_result round-trips with ok true and ok false', () => {
    for (const ok of [true, false]) {
      const value = { ...eventFixtures.tool_result, ok };
      expect(roundTrip(AgentEventSchema, value)).toEqual(value);
    }
  });

  test('tool_result rejects an empty or whitespace summary and a summary over 200 characters', () => {
    for (const summary of ['', '   ', 'a'.repeat(201)]) {
      const result = AgentEventSchema.safeParse({
        ...eventFixtures.tool_result,
        summary,
      });
      expect(result.success).toBe(false);
      if (!result.success)
        expect(result.error.issues[0]?.path).toEqual(['summary']);
    }
    const atLimit = { ...eventFixtures.tool_result, summary: 'a'.repeat(200) };
    expect(roundTrip(AgentEventSchema, atLimit)).toEqual(atLimit);
  });

  test('tool_call carries no arguments and strips a supplied args field', () => {
    expect(roundTrip(AgentEventSchema, eventFixtures.tool_call)).toEqual(
      eventFixtures.tool_call,
    );
    const result = AgentEventSchema.safeParse({
      ...eventFixtures.tool_call,
      args: { query: 'calendar' },
    });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data).toEqual(eventFixtures.tool_call);
  });

  test('finished with reason budget remains available on the current wire', () => {
    const value = {
      ...eventFixtures.finished,
      ok: false,
      reason: 'budget',
      error: 'turn budget exhausted',
      code: 'budget_exhausted',
    };
    expect(roundTrip(AgentEventSchema, value)).toEqual(value);
  });

  test('rejects negative or fractional metrics', () => {
    for (const turns of [-1, 1.5]) {
      const value = {
        ...eventFixtures.finished,
        metrics: { ...eventFixtures.finished.metrics, turns },
      };
      expect(AgentEventSchema.safeParse(value).success).toBe(false);
    }
  });

  test('finished metrics carry tool calls as requested and admitted counts', () => {
    const decoded = AgentEventSchema.parse(eventFixtures.finished);
    expect(decoded.type === 'finished' && decoded.metrics.toolCalls).toEqual({
      requested: 2,
      admitted: 1,
    });
  });

  test('finished metrics reject a plain tool call number and a negative, fractional or missing count', () => {
    for (const toolCalls of [
      1,
      { requested: -1, admitted: 0 },
      { requested: 1.5, admitted: 1 },
      { requested: 1 },
      { admitted: 1 },
    ]) {
      const value = {
        ...eventFixtures.finished,
        metrics: { ...eventFixtures.finished.metrics, toolCalls },
      };
      expect(AgentEventSchema.safeParse(value).success).toBe(false);
    }
  });
});

describe('agent wire tolerates unknown optional fields', () => {
  test('every input member strips an unknown field', () => {
    for (const fixture of Object.values(inputFixtures)) {
      const result = AgentInputSchema.safeParse({
        ...fixture,
        futureField: 'x',
      });
      expect(result.success).toBe(true);
      if (result.success) expect(result.data).toEqual(fixture);
    }
  });

  test('every event member strips an unknown field', () => {
    for (const fixture of Object.values(eventFixtures)) {
      const result = AgentEventSchema.safeParse({
        ...fixture,
        futureField: 'x',
      });
      expect(result.success).toBe(true);
      if (result.success) expect(result.data).toEqual(fixture);
    }
  });
});

describe('agent wire decode failures', () => {
  test('unknown input type fails at the discriminator', () => {
    const result = AgentInputSchema.safeParse({
      type: 'telepathy',
      version: AGENT_WIRE_VERSION,
    });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0]?.path).toEqual(['type']);
  });

  test('unknown event type fails at the discriminator', () => {
    const result = AgentEventSchema.safeParse({
      type: 'telepathy',
      version: AGENT_WIRE_VERSION,
    });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0]?.path).toEqual(['type']);
  });

  test('a wrong or missing version fails on every input member', () => {
    for (const fixture of Object.values(inputFixtures)) {
      for (const version of [1, 2, 3, 5, '4', undefined]) {
        const result = AgentInputSchema.safeParse({ ...fixture, version });
        expect(result.success).toBe(false);
        if (!result.success)
          expect(result.error.issues[0]?.path).toEqual(['version']);
      }
    }
  });

  test('a wrong or missing version fails on every event member', () => {
    for (const fixture of Object.values(eventFixtures)) {
      for (const version of [1, 2, 3, 5, '4', undefined]) {
        const result = AgentEventSchema.safeParse({ ...fixture, version });
        expect(result.success).toBe(false);
        if (!result.success)
          expect(result.error.issues[0]?.path).toEqual(['version']);
      }
    }
  });
});

describe('agent wire through the Envelope codecs', () => {
  const sessionId = SessionId('s-1');

  test('client-dispatched requests retain automatic reasons, planning facts, and reply policy', () => {
    const request: ChartRequest = {
      ...chart(),
      context: {
        ...chart().context,
        updateReasons: [
          {
            type: 'chart_resize',
            previous: { columns: 8, rows: 8 },
            current: { columns: 16, rows: 12 },
          },
          {
            type: 'vessel_mutation',
            instanceId: InstanceId('calendar-main'),
            changes: 'New event',
          },
          {
            type: 'user_intent',
            id: 'r1',
            intent: 'Show the new event',
            referents: { event: { id: 'event-123', version: 2 } },
          },
        ],
      },
      skipReply: true,
    };
    const frame = AgentInputMessage({
      sessionId,
      input: { ...inputFixtures.chart_request, request },
    });
    expect(decodeClientEnvelope(encodeEnvelope(frame))).toEqual(ok(frame));
  });

  test('older peers cannot admit the new dispatch contract', () => {
    for (const version of [1, 2]) {
      const decoded = decodeClientEnvelope({
        type: 'client.agent.input',
        id: 'old-dispatch',
        sessionId,
        input: { ...inputFixtures.chart_request, version },
      });
      expect(decoded.ok).toBe(false);
      if (!decoded.ok) expect(decoded.error.message).toContain('input.version');
    }
  });

  test('dispatch snapshots pass the full Chart validation before reaching a connection', () => {
    for (const request of [
      undefined,
      { ...chart(), layout: { type: 'tiling', tree: [], instances: [] } },
      {
        ...chart(),
        context: {
          ...chart().context,
          chartDimensions: { columns: 0, rows: 8 },
        },
      },
      {
        ...chart(),
        context: { ...chart().context, updateReasons: [{ type: 'refresh' }] },
      },
    ]) {
      const decoded = decodeClientEnvelope({
        type: 'client.agent.input',
        id: 'invalid-dispatch',
        sessionId,
        input: { ...inputFixtures.chart_request, request },
      });
      expect(decoded.ok).toBe(false);
      if (!decoded.ok) expect(decoded.error.kind).toBe('invalid_envelope');
    }
  });

  test('a layout refusal survives decoding even when there are no Action outcomes', () => {
    const frame: AgentInputMessage = {
      type: 'client.agent.input',
      id: MessageId('refused-layout'),
      sessionId,
      input: {
        ...inputFixtures.ui_applied,
        status: 'failed',
        actionOutcomes: [],
      },
    };
    expect(decodeClientEnvelope(JSON.stringify(frame))).toEqual(ok(frame));
  });

  test('version 1 evidence cannot silently turn an unknown batch into success on an older peer', () => {
    const decoded = decodeClientEnvelope({
      type: 'client.agent.input',
      id: 'old-peer',
      sessionId,
      input: { ...inputFixtures.ui_applied, version: 1 },
    });
    expect(decoded.ok).toBe(false);
    if (!decoded.ok) expect(decoded.error.message).toContain('input.version');
  });

  test('missing or contradictory batch evidence cannot claim safe completion', () => {
    for (const evidence of [
      { status: undefined, actionOutcomes: [] },
      { status: 'applied', actionOutcomes: [{ ok: false }] },
      { status: 'failed', actionOutcomes: [{ ok: true }] },
      { status: 'failed', actionOutcomes: [{ ok: false }] },
    ]) {
      const decoded = decodeClientEnvelope({
        type: 'client.agent.input',
        id: 'contradictory-evidence',
        sessionId,
        input: { ...inputFixtures.ui_applied, ...evidence },
      });
      expect(decoded.ok).toBe(false);
      if (!decoded.ok) expect(decoded.error.kind).toBe('invalid_envelope');
    }
  });

  for (const [type, input] of Object.entries(inputFixtures)) {
    test(`client.agent.input carrying ${type}`, () => {
      const frame = AgentInputMessage({
        sessionId,
        id: MessageId(`frame-${type}`),
        input,
      });
      expect(decodeClientEnvelope(encodeEnvelope(frame))).toEqual(ok(frame));
    });
  }

  for (const [type, event] of Object.entries(eventFixtures)) {
    test(`engine.agent.event carrying ${type}`, () => {
      const frame = AgentEventMessage({
        sessionId,
        id: MessageId(`frame-${type}`),
        event,
      });
      expect(decodeServerEnvelope(encodeEnvelope(frame))).toEqual(ok(frame));
    });
  }

  test('engine.agent.event carrying an error with a runId', () => {
    const frame = AgentEventMessage({
      sessionId,
      id: MessageId('frame-error-run'),
      event: { ...eventFixtures.error, runId: RunId('run-1') },
    });
    expect(decodeServerEnvelope(encodeEnvelope(frame))).toEqual(ok(frame));
  });

  test('an unknown inner input type is an invalid_envelope naming the discriminator', () => {
    const decoded = decodeClientEnvelope({
      type: 'client.agent.input',
      id: 'frame-1',
      sessionId: 's-1',
      input: { type: 'telepathy', version: AGENT_WIRE_VERSION },
    });
    expect(decoded.ok).toBe(false);
    if (!decoded.ok) {
      expect(decoded.error.kind).toBe('invalid_envelope');
      expect(decoded.error.message).toContain('input.type');
    }
  });

  test('an unknown inner event type is an invalid_envelope naming the discriminator', () => {
    const decoded = decodeServerEnvelope({
      type: 'engine.agent.event',
      id: 'frame-1',
      sessionId: 's-1',
      event: { type: 'telepathy', version: AGENT_WIRE_VERSION },
    });
    expect(decoded.ok).toBe(false);
    if (!decoded.ok) {
      expect(decoded.error.kind).toBe('invalid_envelope');
      expect(decoded.error.message).toContain('event.type');
    }
  });

  test('a wrong inner input version is an invalid_envelope naming the field', () => {
    const decoded = decodeClientEnvelope({
      type: 'client.agent.input',
      id: 'frame-1',
      sessionId: 's-1',
      input: { ...inputFixtures.utterance, version: 3 },
    });
    expect(decoded.ok).toBe(false);
    if (!decoded.ok) {
      expect(decoded.error.kind).toBe('invalid_envelope');
      expect(decoded.error.message).toContain('input.version');
    }
  });

  test('a wrong inner event version is an invalid_envelope naming the field', () => {
    const decoded = decodeServerEnvelope({
      type: 'engine.agent.event',
      id: 'frame-1',
      sessionId: 's-1',
      event: { ...eventFixtures.finished, version: 3 },
    });
    expect(decoded.ok).toBe(false);
    if (!decoded.ok) {
      expect(decoded.error.kind).toBe('invalid_envelope');
      expect(decoded.error.message).toContain('event.version');
    }
  });

  test('the v3 version gate rejects v4 inputs and events', () => {
    const v3Version = z.object({ version: z.literal(3) });
    expect(
      v3Version.safeParse({ ...inputFixtures.utterance, version: 3 }).success,
    ).toBe(true);
    expect(
      v3Version.safeParse({ ...eventFixtures.finished, version: 3 }).success,
    ).toBe(true);
    expect(v3Version.safeParse(inputFixtures.utterance).success).toBe(false);
    expect(v3Version.safeParse(eventFixtures.finished).success).toBe(false);
  });

  test('a terminal round-trips timeout evidence with both the planned and clarification goals', () => {
    const event = {
      ...eventFixtures.finished,
      ok: false,
      reply: undefined,
      reason: 'error',
      code: 'ui_ack_timeout',
      uiSettlement: {
        inputId: MessageId('in-1'),
        application: { status: 'unknown', changeId: ChangeId('change-1') },
        continuation: 'fenced',
        goals: [
          { verdict: { id: 'r1', status: 'planned' }, status: 'unknown' },
          {
            verdict: {
              id: 'r2',
              status: 'needs_clarification',
              question: 'Which event?',
              options: ['Morning', 'Afternoon'],
            },
            status: 'needs_clarification',
          },
        ],
      },
    } as const;
    const frame = AgentEventMessage({ sessionId: SessionId('s-1'), event });
    expect(decodeServerEnvelope(encodeEnvelope(frame))).toEqual(
      ok({ ...frame, event: { ...event, reply: undefined } }),
    );
    expect(
      AgentEventSchema.safeParse({
        ...event,
        uiSettlement: { ...event.uiSettlement, continuation: 'safe' },
      }).success,
    ).toBe(false);
    expect(
      AgentEventSchema.safeParse({
        ...event,
        uiSettlement: {
          ...event.uiSettlement,
          application: {
            status: 'not_dispatched',
            changeId: ChangeId('change-1'),
          },
        },
      }).success,
    ).toBe(false);
  });
});
