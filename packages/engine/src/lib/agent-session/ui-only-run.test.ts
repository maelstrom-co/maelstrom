import { expect, test } from 'bun:test';

import {
  AGENT_WIRE_VERSION,
  type AgentEvent,
  type AgentUtteranceInput,
  type DiagnosticMetadata,
  MessageId,
} from '@maelstrom-co/protocol';

import { makeTilingRequest } from '../__test-helpers__/fixtures.js';
import { createOrderedEmitter } from './ordered-emitter.js';
import type {
  ScreenChangeJob,
  ScreenChangeQueue,
} from './screen-change-queue.js';
import type { ScreenChangeResult } from './screen-change-result.js';
import { createUiOnlyRuns } from './ui-only-run.js';

test('each utterance is submitted as one reply goal after its acceptance events, in arrival order', () => {
  const { runs, queue, events } = setup();
  const seenAtSubmit: string[][] = [];
  queue.onRequest = () => seenAtSubmit.push(events.map(describe));
  events.subscribeNested((event) => {
    if (event.type === 'accepted' && event.inputId === 'first')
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
  expect(seenAtSubmit[0]).toEqual(['placeholder:first', 'accepted:first']);
  expect(events.map(describe)).toEqual([
    'placeholder:first',
    'accepted:first',
    'placeholder:second',
    'accepted:second',
  ]);
});

test('run.started is observed through the job start hook, once', () => {
  const { runs, queue, observed } = setup();
  void runs.enqueue(utterance('first'));
  expect(observed.map((entry) => entry.kind)).toEqual([
    'engine.agent.input.accepted',
  ]);
  queue.jobs[0]?.onStart?.();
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
    'unknown without a code',
    { status: 'unknown', summary: '', userMessage: 'Done.' },
    ['message', 'finished'],
    { ok: true, reply: 'Done.' },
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
    expect(runs.pendingRuns()).toBe(0);
  },
);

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

function setup() {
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
  const observed: { kind: string; metadata: DiagnosticMetadata }[] = [];
  const runs = createUiOnlyRuns({
    screenChanges: queue.queue,
    events: emitter,
    observe: (_runId, _inputId, kind, metadata) =>
      observed.push({ kind, metadata }),
    clock: () => 0,
  });
  return { runs, queue, events, observed };
}

function fakeQueue() {
  const jobs: ScreenChangeJob[] = [];
  const answers: ((result: ScreenChangeResult) => void)[] = [];
  const state = {
    jobs,
    notedCharts: [] as unknown[],
    closed: false,
    onRequest: () => {},
    settle(index: number, result: ScreenChangeResult) {
      answers[index]?.(result);
    },
    queue: undefined as unknown as ScreenChangeQueue,
  };
  state.queue = {
    request(job) {
      state.onRequest();
      jobs.push(job);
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

function describe(event: AgentEvent): string {
  return 'inputId' in event ? `${event.type}:${event.inputId}` : event.type;
}
