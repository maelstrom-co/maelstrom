import { expect, mock, test } from 'bun:test';

import {
  AGENT_WIRE_VERSION,
  type AgentEvent,
  SessionId,
  ok,
} from '@maelstrom-co/protocol';

import { createEngine, createInMemoryStore } from '../../index.js';
import {
  buildGridResponse,
  makeGridRequest,
  silentLogger,
} from '../__test-helpers__/fixtures.js';
import { waitUntil } from './__test-helpers__/agent-session-harness.js';
import { createFakeAgentRunTime } from './__test-helpers__/fake-agent-run-time.js';
import { HISTORY_THROTTLE_MS } from './history-throttle.js';

test.each(['schedule', 'cancel'] as const)(
  'reply history publishes and retains a settled Chart request when timer %s throws',
  async (failure) => {
    const time = createFakeAgentRunTime();
    const sessionId = SessionId('settled-history');
    const engine = createEngine({
      logger: silentLogger,
      retry: false,
      planner: async () =>
        ok(buildGridResponse({ userMessage: 'Done', executionPlan: [] })),
    });
    const cancelReply = mock(() => {
      throw new Error('Reply timer cleared.');
    });
    const connection = engine.openConnection({
      sessionId,
      user: null,
      scheduleTimeout(callback, delay) {
        if (delay !== HISTORY_THROTTLE_MS)
          return time.clock.scheduleTimeout(callback, delay);
        if (failure === 'schedule') throw new Error('Reply timer unavailable.');
        const cancel = time.clock.scheduleTimeout(callback, delay);
        return () => {
          cancel();
          cancelReply();
        };
      },
    });
    const events: AgentEvent[] = [];
    connection.subscribe((event) => events.push(event));
    const chart = makeGridRequest();
    try {
      const run = connection.send({
        type: 'chart_request',
        inputId: 'request',
        version: AGENT_WIRE_VERSION,
        request: chart,
      });
      await waitUntil(() => events.some((event) => event.type === 'ui_change'));
      const change = events.find((event) => event.type === 'ui_change');
      if (!change) throw new Error('Missing UI change.');
      await connection.send({
        type: 'ui_applied',
        acknowledgmentId: 'reply-ack',
        version: AGENT_WIRE_VERSION,
        changeId: change.changeId,
        chart,
        status: 'applied',
        actionOutcomes: [],
      });
      await run;
      const terminal = events.find((event) => event.type === 'finished');
      expect(terminal).toMatchObject({ ok: true });
      const entry = {
        kind: 'turn',
        id: 'request',
        uiOutcome: {
          settlement: {
            inputId: 'request',
            continuation: 'safe',
            application: { status: 'applied', changeId: change.changeId },
          },
        },
      };
      expect(await connection.getHistory()).toMatchObject([entry]);
      expect(
        events.filter(({ type }) => type === 'history').at(-1),
      ).toMatchObject({ entry });
    } finally {
      expect(() => connection.close()).not.toThrow();
    }
    expect(cancelReply).toHaveBeenCalledTimes(failure === 'cancel' ? 1 : 0);
    expect(time.pending()).toBe(0);
  },
);

test('a client-dispatched turn records the observed refusal only in its connection transcript', async () => {
  const store = createInMemoryStore();
  const get = mock(store.get);
  const append = mock(store.append);
  const sessionId = SessionId('isolated-dispatch');
  const engine = createEngine({
    logger: silentLogger,
    retry: false,
    history: { store: { ...store, get, append } },
    planner: async () => ok(buildGridResponse({ userMessage: 'Done' })),
  });
  const chart = makeGridRequest();
  const connection = engine.openConnection({ sessionId, user: null });
  const events: AgentEvent[] = [];
  connection.subscribe((e) => events.push(e));
  try {
    const run = connection.send({
      type: 'chart_request',
      inputId: 'first',
      version: AGENT_WIRE_VERSION,
      request: chart,
    });
    await waitUntil(() => events.some((e) => e.type === 'ui_change'));
    const change = events.find((e) => e.type === 'ui_change');
    if (!change) throw new Error('Missing UI change');
    await connection.send({
      type: 'ui_applied',
      acknowledgmentId: 'history-ack',
      version: AGENT_WIRE_VERSION,
      changeId: change.changeId,
      chart,
      status: 'failed',
      actionOutcomes: [],
    });
    await run;
    const history = await connection.getHistory();
    expect(history).toMatchObject([
      {
        kind: 'turn',
        id: 'first',
        uiChange: expect.stringContaining('refused'),
      },
    ]);
    expect(JSON.stringify(history)).not.toContain('Done');
    expect(get).not.toHaveBeenCalled();
    expect(append).not.toHaveBeenCalled();
  } finally {
    connection.close();
  }
});
