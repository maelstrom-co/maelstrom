import { describe, expect, test } from 'bun:test';

import type {
  AssistantInjectionMessage as AssistantInjectionMessageType,
  ClientEnvelope,
  SessionHistoryEntry,
} from '@maelstrom-co/protocol';
import {
  AcknowledgedAssistantMessage,
  AssistantInjectionMessage,
  ChartRequestMessage,
  HistoryGetMessage,
  MessageId,
  SessionId,
} from '@maelstrom-co/protocol';

import {
  handleAgentConnectionEnvelope,
  isAgentConnectionEnvelope,
} from './agent-connection-envelope.js';
import type {
  AgentConnection,
  AssistantMessageOutcome,
} from './agent-session/connection.js';

const sessionId = SessionId('session-1');

const historyEntries: readonly SessionHistoryEntry[] = [
  {
    kind: 'injection',
    id: MessageId('injected-1'),
    sessionId,
    timestamp: 1,
    content: 'Welcome back.',
  },
];

describe('isAgentConnectionEnvelope', () => {
  test('selects history reads and both assistant injection frames only', () => {
    const accepted: ClientEnvelope[] = [
      HistoryGetMessage({ sessionId }),
      AcknowledgedAssistantMessage({ sessionId, content: 'hi' }),
      AssistantInjectionMessage({ sessionId, content: 'hi' }),
    ];
    for (const envelope of accepted)
      expect(isAgentConnectionEnvelope(envelope)).toBe(true);

    const chartRequest = ChartRequestMessage({
      sessionId,
      request: {
        type: 'chart_request',
        context: {
          updateReasons: [{ type: 'user_intent', intent: 'hi' }],
          chartDimensions: { rows: 8, columns: 12 },
          layoutMode: 'grid',
        },
        instances: [],
        vessels: [],
        layout: { type: 'grid', positions: [] },
      },
    });
    expect(isAgentConnectionEnvelope(chartRequest)).toBe(false);
  });
});

describe('handleAgentConnectionEnvelope', () => {
  test('answers a history read with the connection history, correlated to the request', async () => {
    const request = HistoryGetMessage({ sessionId, id: MessageId('read-1') });

    const reply = await handleAgentConnectionEnvelope(
      fakeConnection({ history: historyEntries }),
      request,
    );

    expect(reply).toEqual({
      type: 'engine.history.response',
      requestId: MessageId('read-1'),
      entries: historyEntries,
    });
  });

  test.each(['inserted', 'deduped'] as const)(
    'answers an acknowledged injection with outcome %s',
    async (outcome) => {
      const added: AssistantInjectionMessageType[] = [];
      const request = AcknowledgedAssistantMessage({
        sessionId,
        id: MessageId('inject-1'),
        timestamp: 42,
        content: 'Welcome back.',
      });

      const reply = await handleAgentConnectionEnvelope(
        fakeConnection({ added, outcome: { ok: true, outcome } }),
        request,
      );

      expect(reply).toEqual({
        type: 'engine.assistant_message.result',
        requestId: MessageId('inject-1'),
        sessionId,
        outcome,
      });
      expect(added).toEqual([
        {
          type: 'assistant_message',
          sessionId,
          id: MessageId('inject-1'),
          timestamp: 42,
          content: 'Welcome back.',
        },
      ]);
    },
  );

  test('answers a refused acknowledged injection with a correlated engine.error carrying the refusal code', async () => {
    const request = AcknowledgedAssistantMessage({
      sessionId,
      id: MessageId('inject-2'),
      content: 'Too long.',
    });

    const reply = await handleAgentConnectionEnvelope(
      fakeConnection({
        outcome: {
          ok: false,
          code: 'ValidationError',
          error: 'The message is too long.',
        },
      }),
      request,
    );

    expect(reply).toEqual({
      type: 'engine.error',
      requestId: MessageId('inject-2'),
      sessionId,
      error: 'The message is too long.',
      code: 'ValidationError',
    });
  });

  test.each([
    ['history read', HistoryGetMessage({ sessionId, id: MessageId('m-1') })],
    [
      'acknowledged injection',
      AcknowledgedAssistantMessage({
        sessionId,
        id: MessageId('m-1'),
        content: 'hi',
      }),
    ],
  ] as const)(
    'maps a throwing connection on a %s to a fixed-text engine.error',
    async (_label, request) => {
      const reply = await handleAgentConnectionEnvelope(
        throwingConnection(),
        request,
      );

      expect(reply).toEqual({
        type: 'engine.error',
        requestId: MessageId('m-1'),
        sessionId,
        error: 'The conversation could not be read or updated.',
      });
      expect(JSON.stringify(reply)).not.toContain('secret detail');
    },
  );

  test.each([
    [
      'inserted',
      fakeConnection({ outcome: { ok: true, outcome: 'inserted' } }),
    ],
    [
      'refused',
      fakeConnection({
        outcome: { ok: false, code: 'connection_closed', error: 'Closed.' },
      }),
    ],
    ['throwing', throwingConnection()],
  ] as const)(
    'yields no reply for a legacy assistant_message when %s',
    async (_label, connection) => {
      const request = AssistantInjectionMessage({ sessionId, content: 'hi' });

      expect(await handleAgentConnectionEnvelope(connection, request)).toBe(
        null,
      );
    },
  );

  test('passes the legacy assistant_message to the connection unchanged', async () => {
    const added: AssistantInjectionMessageType[] = [];
    const request = AssistantInjectionMessage({ sessionId, content: 'hi' });

    await handleAgentConnectionEnvelope(fakeConnection({ added }), request);

    expect(added).toEqual([request]);
  });
});

function fakeConnection(options: {
  history?: readonly SessionHistoryEntry[];
  outcome?: AssistantMessageOutcome;
  added?: AssistantInjectionMessageType[];
}): AgentConnection {
  return {
    send: () => Promise.resolve(),
    subscribe: () => () => {},
    getHistory: () => Promise.resolve(options.history ?? []),
    addAssistantMessage: (message) => {
      options.added?.push(message);
      return Promise.resolve(
        options.outcome ?? { ok: true, outcome: 'inserted' },
      );
    },
    close: () => {},
  };
}

function throwingConnection(): AgentConnection {
  return {
    ...fakeConnection({}),
    getHistory: () => Promise.reject(new Error('secret detail')),
    addAssistantMessage: () => Promise.reject(new Error('secret detail')),
  };
}
