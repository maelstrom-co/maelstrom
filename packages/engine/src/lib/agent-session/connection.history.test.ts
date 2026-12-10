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
