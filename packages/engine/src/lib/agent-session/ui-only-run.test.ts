import { expect, spyOn, test } from 'bun:test';

import {
  AGENT_WIRE_VERSION,
  type AgentEvent,
  type AgentUtteranceInput,
  type DiagnosticMetadata,
  type MaelstromResponse,
  MessageId,
  ok,
  type SessionHistoryEntry,
  SessionId,
} from '@maelstrom-co/protocol';

import { makeTilingRequest } from '../__test-helpers__/fixtures.js';
import type { Logger } from '../logger.js';
import { createOrderedEmitter } from './ordered-emitter.js';
import {
  createScreenChangeQueue,
  type ScreenChangeJob,
  type ScreenChangeQueue,
  type ScreenChangeRequestOptions,
} from './screen-change-queue.js';
import type { ScreenChangeResult } from './screen-change-result.js';
import { createTranscript } from './transcript.js';
import { createUiOnlyRuns } from './ui-only-run.js';

const SESSION_ID = SessionId('ui-only');
const silentLogger: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

test.each(['placeholder', 'accepted'] as const)(
  'input sent from the %s listener is submitted after the acceptance events of both utterances, in arrival order',
  (type) => {
    const { runs, queue, events, observed } = setup();
    const seenAtSubmit: string[][] = [];
    const observedAtSubmit: string[][] = [];
    queue.onRequest = () => {
      seenAtSubmit.push(events.map(describe));
      observedAtSubmit.push(observed.map(describeObserved));
    };
    events.subscribeNested((event) => {
      if (event.type === type && event.inputId === 'first')
        void runs.enqueue(utterance('second'));
    });

    void runs.enqueue(utterance('first'));

    expect(queue.jobs.map((job) => job.inputId)).toEqual([
      MessageId('first'),
      MessageId('second'),
    ]);
    expect(queue.jobs[0]).toMatchObject({
      reply: true,
      goals: [{ callId: 'first', goal: 'say first' }],
    });
    expect(queue.notedCharts).toHaveLength(2);
    const acceptance = [
      'placeholder:first',
      'accepted:first',
      'placeholder:second',
      'accepted:second',
    ];
    expect(seenAtSubmit).toEqual([acceptance, acceptance]);
    expect(events.map(describe)).toEqual(acceptance);
    expect(observedAtSubmit).toEqual([
      ['engine.agent.input.accepted:first'],
      [
        'engine.agent.input.accepted:first',
        'engine.agent.input.accepted:second',
      ],
    ]);
  },
);

test('input.accepted is observed before the run is submitted and run.started follows it', () => {
  const { runs, queue, observed } = setup();
  queue.startOnRequest = true;
  void runs.enqueue(utterance('first'));
  expect(observed.map(describeObserved)).toEqual([
    'engine.agent.input.accepted:first',
    'engine.agent.run.started:first',
  ]);
});

test('an unavailable timing sample cannot strand accepted work', async () => {
  const { runs, queue, events } = setup(() => {
    throw new Error('Clock unavailable');
  });
  const sending = runs.enqueue(utterance('first'));
  queue.settle(0, { status: 'applied', summary: '' });
  await sending;

  expect(events.at(-1)).toMatchObject({
    type: 'finished',
    ok: true,
    metrics: { elapsedMs: 0 },
  });
  expect(runs.pendingRuns()).toBe(0);
});

test('close from a second placeholder listener after the first sent input starts no Planner call', async () => {
  const { runs, queue, events } = setup();
  events.subscribeNested((event) => {
    if (event.type === 'placeholder' && event.inputId === 'first')
      void runs.enqueue(utterance('second'));
  });
  events.subscribeNested((event) => {
    if (event.type === 'placeholder') runs.close();
  });

  await runs.enqueue(utterance('first'));
  await Promise.resolve();

  expect(queue.jobs).toEqual([]);
  expect(runs.pendingRuns()).toBe(0);
});

test('input sent from a finished listener is submitted once its acceptance events were delivered', async () => {
  const { runs, queue, events } = setup();
  const seenAtSubmit: string[][] = [];
  queue.onRequest = () => seenAtSubmit.push(events.map(describe));
  let second: Promise<void> | undefined;
  events.subscribeNested((event) => {
    if (event.type === 'finished' && second === undefined)
      second = runs.enqueue(utterance('second'));
  });

  const first = runs.enqueue(utterance('first'));
  queue.settle(0, { status: 'applied', summary: '', userMessage: 'Done.' });
  await first;
  await Promise.resolve();

  expect(queue.jobs.map((job) => job.inputId)).toEqual([
    MessageId('first'),
    MessageId('second'),
  ]);
  expect(seenAtSubmit[1]?.slice(-2)).toEqual([
    'placeholder:second',
    'accepted:second',
  ]);
  queue.settle(1, { status: 'applied', summary: '' });
  await second;
  expect(runs.pendingRuns()).toBe(0);
});

test('input sent from an error listener is submitted once its acceptance events were delivered', async () => {
  const { runs, queue, events, emitter } = setup();
  const seenAtSubmit: string[][] = [];
  queue.onRequest = () => seenAtSubmit.push(events.map(describe));
  events.subscribeNested((event) => {
    if (event.type === 'error') void runs.enqueue(utterance('second'));
  });

  void runs.enqueue(utterance('first'));
  emitter.emit({
    type: 'error',
    version: AGENT_WIRE_VERSION,
    code: 'ui_ack_timeout',
    error: 'The UI acknowledgement did not arrive.',
  });
  await Promise.resolve();

  expect(queue.jobs.map((job) => job.inputId)).toEqual([
    MessageId('first'),
    MessageId('second'),
  ]);
  expect(seenAtSubmit[1]?.slice(-3)).toEqual([
    'error',
    'placeholder:second',
    'accepted:second',
  ]);
});

test('run.started is observed through the started event, once', () => {
  const { runs, queue, observed } = setup();
  void runs.enqueue(utterance('first'));
  expect(observed.map((entry) => entry.kind)).toEqual([
    'engine.agent.input.accepted',
  ]);
  queue.listeners[0]?.({ type: 'started' });
  expect(observed.at(-1)).toMatchObject({
    kind: 'engine.agent.run.started',
    metadata: { disposition: 'ui_only' },
  });
});

test.each([
  [
    'applied with a reply',
    { status: 'applied', summary: '', userMessage: 'Done.' },
    ['message', 'finished'],
    { ok: true, reply: 'Done.' },
  ],
  [
    'a no-op plan on an unconfirmed screen',
    { status: 'unknown', summary: '', userMessage: 'Done.' },
    ['message', 'finished'],
    { ok: true, reply: 'Done.', screenUnconfirmed: true },
  ],
  [
    'a Planner verdict that failed without a code',
    { status: 'failed', summary: '' },
    ['finished'],
    { ok: false, code: 'planning_failed', error: 'The UI request failed.' },
  ],
  [
    'an apply failure',
    { status: 'failed', summary: '', code: 'ui_apply_failed' },
    ['finished'],
    {
      ok: false,
      code: 'ui_apply_failed',
      error: 'The UI change could not be fully applied.',
    },
  ],
  [
    'a clarification',
    {
      status: 'needs_clarification',
      summary: '',
      question: 'Which one?',
      options: ['Inbox', 'Sent'],
    },
    ['message', 'finished'],
    { ok: true, reply: 'Which one?\nInbox, Sent' },
  ],
  [
    'a clarification on an unconfirmed screen',
    {
      status: 'needs_clarification',
      summary: '',
      question: 'Which one?',
      screenUnconfirmed: true,
    },
    ['message', 'finished'],
    { ok: true, reply: 'Which one?', screenUnconfirmed: true },
  ],
  [
    'a clarification whose partial change failed',
    {
      status: 'needs_clarification',
      summary: '',
      question: 'Which one?',
      code: 'ui_apply_failed',
    },
    ['finished'],
    {
      ok: false,
      code: 'ui_apply_failed',
      error: 'The UI change could not be fully applied.',
    },
  ],
  [
    'a clarification whose partial change was not acknowledged',
    {
      status: 'needs_clarification',
      summary: '',
      question: 'Which one?',
      code: 'ui_ack_timeout',
    },
    ['finished'],
    {
      ok: false,
      code: 'ui_ack_timeout',
      error: 'The UI acknowledgement did not arrive.',
    },
  ],
  [
    'a code named like an Object prototype key',
    { status: 'failed', summary: '', code: 'toString' },
    ['finished'],
    { ok: false, code: 'toString', error: 'The UI request failed.' },
  ],
  [
    'an acknowledgement timeout',
    { status: 'unknown', summary: '', code: 'ui_ack_timeout' },
    ['finished'],
    {
      ok: false,
      code: 'ui_ack_timeout',
      error: 'The UI acknowledgement did not arrive.',
    },
  ],
] as const)(
  '%s ends the run as expected',
  async (_name, result, types, finished) => {
    const { runs, queue, events } = setup();
    const done = runs.enqueue(utterance('first'));
    queue.settle(0, result);
    await done;
    expect(events.slice(2).map((event) => event.type)).toEqual([...types]);
    expect(events.at(-1)).toMatchObject(finished);
    expect(events.at(-1)).not.toHaveProperty(finished.ok ? 'code' : 'reply');
    if (!('screenUnconfirmed' in finished))
      expect(events.at(-1)).not.toHaveProperty('screenUnconfirmed');
    expect(runs.pendingRuns()).toBe(0);
  },
);

test.each([
  [
    'a success',
    { status: 'applied', summary: '', userMessage: 'Done.' },
    'Done.',
    { reason: 'completed' },
  ],
  [
    'a clarification with options',
    {
      status: 'needs_clarification',
      summary: '',
      question: 'Which one?',
      options: ['Inbox', 'Sent'],
    },
    'Which one?\nInbox, Sent',
    { reason: 'completed' },
  ],
  [
    'an apply failure',
    { status: 'failed', summary: '', code: 'ui_apply_failed' },
    undefined,
    {
      reason: 'error',
      code: 'ui_apply_failed',
      error: 'The UI change could not be fully applied.',
    },
  ],
  [
    'a Planner verdict that failed without a code',
    { status: 'failed', summary: '' },
    undefined,
    {
      reason: 'error',
      code: 'planning_failed',
      error: 'The UI request failed.',
    },
  ],
] as const)(
  'a started run records its input, then the reply and ending of %s as soon as its job settles',
  async (_name, result, reply, ending) => {
    const { runs, queue, transcript } = setup();
    const recordEnding = spyOn(transcript, 'recordEnding');
    queue.startOnRequest = true;
    const done = runs.enqueue(utterance('first'));

    queue.settle(0, result);

    expect(recordEnding.mock.calls).toMatchObject([
      [queue.jobs[0]?.runId, ending],
    ]);
    expect(transcript.readHistory(SESSION_ID)).toMatchObject([
      {
        kind: 'turn',
        id: MessageId('first'),
        sessionId: SESSION_ID,
        timestamp: 0,
        userIntent: 'say first',
        ...(reply === undefined ? {} : { assistantMessage: reply }),
        uiOutcome: {
          settlement: { inputId: 'first' },
          ...(ending.reason === 'error'
            ? { failure: { code: ending.code } }
            : {}),
        },
      },
    ]);
    await done;
    expect(recordEnding).toHaveBeenCalledTimes(1);
  },
);

test('a run whose job fails before it starts writes nothing to the transcript', async () => {
  const { runs, queue, events, transcript } = setup();
  const done = runs.enqueue(utterance('first'));

  queue.settle(0, { status: 'failed', summary: '', code: 'missing_chart' });
  await done;

  expect(events.at(-1)).toMatchObject({
    type: 'finished',
    ok: false,
    code: 'missing_chart',
  });
  expect(transcript.renderPriorMessages()).toEqual([]);
  expect(transcript.readHistory(SESSION_ID)).toEqual([]);
});

test('a queued run starts only after the run before it recorded its reply and ending', async () => {
  const { runs, transcript, historyAtStart } = setupOnScreenChangeQueue();

  const first = runs.enqueue(utterance('first'));
  const second = runs.enqueue(utterance('second'));
  await Promise.all([first, second]);

  expect(transcript.renderPriorMessages()).toEqual([
    { role: 'user', content: 'say first' },
    { role: 'assistant', content: 'Reply to first' },
    { role: 'user', content: 'say second' },
    { role: 'assistant', content: 'Reply to second' },
  ]);
  expect(historyAtStart.get('second')).toMatchObject([
    {
      kind: 'turn',
      id: 'first',
      userIntent: 'say first',
      assistantMessage: 'Reply to first',
    },
    { kind: 'turn', id: 'second', userIntent: 'say second' },
  ]);
});

test('close resolves pending runs, closes the queue and emits nothing for their cancelled results', async () => {
  const { runs, queue, events } = setup();
  const first = runs.enqueue(utterance('first'));
  const second = runs.enqueue(utterance('second'));
  runs.close();
  await first;
  await second;
  queue.settle(0, { status: 'cancelled', summary: '' });
  await Promise.resolve();
  expect(queue.closed).toBe(true);
  expect(runs.pendingRuns()).toBe(0);
  expect(events.map((event) => event.type)).toEqual([
    'placeholder',
    'accepted',
    'placeholder',
    'accepted',
  ]);
  await runs.enqueue(utterance('late'));
  expect(queue.jobs).toHaveLength(2);
});

test('close from a placeholder listener submits nothing', () => {
  const { runs, queue, events } = setup();
  events.subscribeNested(() => runs.close());
  void runs.enqueue(utterance('first'));
  expect(queue.jobs).toEqual([]);
});

function setup(clock = () => 0) {
  const emitter = createOrderedEmitter<AgentEvent>();
  const events: AgentEvent[] & {
    subscribeNested: (listener: (event: AgentEvent) => void) => void;
  } = Object.assign([] as AgentEvent[], {
    subscribeNested: (listener: (event: AgentEvent) => void) => {
      emitter.subscribe(listener);
    },
  });
  emitter.subscribe((event) => {
    events.push(event);
  });
  const queue = fakeQueue();
  const observed: {
    kind: string;
    inputId: string;
    metadata: DiagnosticMetadata;
  }[] = [];
  const transcript = createTranscript();
  const runs = createUiOnlyRuns({
    screenChanges: queue.queue,
    events: emitter,
    observe: (_runId, inputId, kind, metadata) =>
      observed.push({ kind, inputId, metadata }),
    clock,
    wallClock: () => 0,
    transcript,
  });
  return { runs, queue, events, observed, emitter, transcript };
}

// Each run's Planner call answers a no-op plan with a reply, so a run settles without an acknowledgement.
function setupOnScreenChangeQueue() {
  const events = createOrderedEmitter<AgentEvent>();
  const transcript = createTranscript();
  const historyAtStart = new Map<string, readonly SessionHistoryEntry[]>();
  const screenChanges = createScreenChangeQueue({
    planner: async ({ request, owner }) =>
      ok({
        type: 'response',
        response: {
          type: 'maelstrom_response',
          requestId: MessageId('planner-request'),
          rationale: '',
          layout: structuredClone(
            request.layout,
          ) as MaelstromResponse['layout'],
          executionPlan: [],
          userMessage: `Reply to ${owner.inputId}`,
        },
      }),
    events,
    diagnostics: { run: () => undefined, session: () => undefined },
    recordScreenNote: (runId, turnId, text) =>
      transcript.recordScreenNote(runId, turnId, text),
    recordUiChange: (runId, turnId, text) =>
      transcript.recordUiChange(runId, turnId, text),
    logger: silentLogger,
    scheduleTimeout: () => () => undefined,
    acknowledgementTimeoutMs: 5_000,
  });
  const runs = createUiOnlyRuns({
    screenChanges,
    events,
    observe: (_runId, inputId, kind) => {
      if (kind === 'engine.agent.run.started')
        historyAtStart.set(inputId, transcript.readHistory(SESSION_ID));
    },
    clock: () => 0,
    wallClock: () => 0,
    transcript,
  });
  return { runs, transcript, historyAtStart };
}

function fakeQueue() {
  const jobs: ScreenChangeJob[] = [];
  const listeners: (ScreenChangeRequestOptions['onEvent'] | undefined)[] = [];
  const answers: ((result: ScreenChangeResult) => void)[] = [];
  const state = {
    jobs,
    listeners,
    notedCharts: [] as unknown[],
    closed: false,
    onRequest: () => {},
    startOnRequest: false,
    // Like the real queue: the settled event arrives at once and never after close.
    settle(index: number, result: ScreenChangeResult) {
      answers[index]?.(result);
      if (!state.closed)
        listeners[index]?.({ type: 'settled', results: [result] });
    },
    queue: undefined as unknown as ScreenChangeQueue,
  };
  state.queue = {
    request(job, options) {
      state.onRequest();
      jobs.push(job);
      listeners.push(options?.onEvent);
      if (state.startOnRequest) options?.onEvent?.({ type: 'started' });
      return [
        new Promise<ScreenChangeResult>((resolve) => {
          answers.push(resolve);
        }),
      ];
    },
    noteChart: (chart) => {
      state.notedCharts.push(chart);
    },
    acknowledge: () => undefined,
    whenIdle: () => Promise.resolve(),
    dropRun: () => undefined,
    close: () => {
      state.closed = true;
    },
  };
  return state;
}

function utterance(inputId: string): AgentUtteranceInput {
  return {
    type: 'utterance',
    version: AGENT_WIRE_VERSION,
    inputId: MessageId(inputId),
    text: `say ${inputId}`,
    source: 'voice',
    chart: makeTilingRequest(),
  };
}

function describeObserved(entry: { kind: string; inputId: string }): string {
  return `${entry.kind}:${entry.inputId}`;
}

function describe(event: AgentEvent): string {
  return 'inputId' in event ? `${event.type}:${event.inputId}` : event.type;
}
