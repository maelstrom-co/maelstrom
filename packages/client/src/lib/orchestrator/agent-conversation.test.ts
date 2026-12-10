import { describe, expect, it, mock } from 'bun:test';

import {
  AGENT_WIRE_VERSION,
  ActionName,
  ChangeId,
  type ChartRequest,
  InstanceId,
  type MaelstromResponse,
  MessageId,
  RunId,
  type SessionHistoryEntry,
  SessionId,
} from '@maelstrom-co/protocol';

import {
  agentUiChangeEvent,
  createMockAgentConnector,
} from '../__test-helpers__/agent-connector-mock.js';
import type { Logger } from '../utils/logger.js';
import { AgentConversation } from './agent-conversation.js';
import type { AgentConversationEvents } from './conversation-event.types.js';

const emptyResponse: MaelstromResponse = {
  type: 'maelstrom_response',
  requestId: MessageId('response-1'),
  rationale: 'agent change',
  executionPlan: [],
  layout: { type: 'tiling', tree: [], instances: [] },
};

const emptyChart: ChartRequest = {
  type: 'chart_request',
  context: {
    layoutMode: 'tiling',
    chartDimensions: { columns: 12, rows: 8 },
    updateReasons: [],
  },
  layout: emptyResponse.layout,
  instances: [],
  vessels: [],
};

describe('AgentConversation', () => {
  it('hands a pushed history entry to receiveHistory without surfacing an event or a conversation', () => {
    const agent = createMockAgentConnector();
    const received: SessionHistoryEntry[] = [];
    const conversation = new AgentConversation({
      currentConnector: () => agent.connector,
      buildChart: () => ({}) as ChartRequest,
      dispatchChange: () => Promise.reject(new Error('unused')),
      captureFence: () => () => null,
      logger: { warn: () => {} } as unknown as Logger,
      agentRunStaleTimeoutMs: Number.POSITIVE_INFINITY,
      diagnostics: { emit: () => {} },
      now: () => 0,
      receiveHistory: (entry) => received.push(entry),
    });
    conversation.attach();
    const losses: AgentConversationEvents['conversation_lost'][] = [];
    conversation.events.on('conversation_lost', (event) => losses.push(event));
    const entry: SessionHistoryEntry = {
      kind: 'turn',
      id: MessageId('input-1'),
      sessionId: SessionId('session-1'),
      timestamp: 1,
      userIntent: 'hi',
    };
    try {
      agent.emit({ type: 'history', version: AGENT_WIRE_VERSION, entry });
      conversation.reportDisconnected();

      expect(received).toEqual([entry]);
      expect(losses).toEqual([]);
    } finally {
      conversation.dispose();
    }
  });

  it('keeps missing Action evidence off the wire while notifying positional subscribers', async () => {
    const agent = createMockAgentConnector();
    const conversation = new AgentConversation({
      currentConnector: () => agent.connector,
      buildChart: () => ({}) as ChartRequest,
      dispatchChange: async () => ({
        batch: { status: 'unknown', error: new Error('queue unavailable') },
        actions: undefined,
        chart: emptyChart,
      }),
      captureFence: () => () => null,
      logger: { warn: () => {} } as unknown as Logger,
      agentRunStaleTimeoutMs: Number.POSITIVE_INFINITY,
      diagnostics: { emit: () => {} },
      now: () => 0,
      receiveHistory: () => {},
    });
    try {
      conversation.attach();
      const changes: AgentConversationEvents['ui_change'][] = [];
      conversation.events.on('ui_change', (event) => changes.push(event));
      const applied = agent.nextInput('ui_applied');
      agent.emit(
        agentUiChangeEvent(RunId('run-1'), ChangeId('change-1'), {
          ...emptyResponse,
          executionPlan: [
            { instanceId: InstanceId('board'), action: ActionName('record') },
          ],
        }),
      );
      expect(await applied).toMatchObject({
        status: 'unknown',
        chart: emptyChart,
        actionOutcomes: [],
      });
      expect(changes).toMatchObject([
        {
          status: 'unknown',
          actionOutcomes: [{ ok: false, error: 'no result recorded' }],
        },
      ]);
    } finally {
      conversation.dispose();
    }
  });

  it('reports a rejected dispatch without reading a later Chart to acknowledge it', async () => {
    const agent = createMockAgentConnector();
    const warn = mock((..._args: unknown[]) => {});
    const buildChart = mock(() => emptyChart);
    const conversation = new AgentConversation({
      currentConnector: () => agent.connector,
      buildChart,
      dispatchChange: () => Promise.reject(new Error('queue gone')),
      captureFence: () => () => null,
      logger: { warn } as unknown as Logger,
      agentRunStaleTimeoutMs: Number.POSITIVE_INFINITY,
      diagnostics: { emit: () => {} },
      now: () => 0,
      receiveHistory: () => {},
    });
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      conversation.attach();
      const changes: AgentConversationEvents['ui_change'][] = [];
      conversation.events.on('ui_change', (event) => changes.push(event));

      agent.emit(
        agentUiChangeEvent(RunId('run-1'), ChangeId('change-1'), emptyResponse),
      );
      await new Promise((resolve) => setImmediate(resolve));

      expect(changes.map((change) => change.changeId)).toEqual([
        ChangeId('change-1'),
      ]);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toContain(
        'ui_applied for change-1 was not sent',
      );
      expect(warn.mock.calls[0]?.[1]).toEqual(new Error('queue gone'));
      expect(buildChart).not.toHaveBeenCalled();
      expect(agent.inputs).toEqual([]);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
      conversation.dispose();
    }
  });

  it('answers not_sent without sending, stops the stale watch and keeps no conversation when onSending throws', async () => {
    const agent = createMockAgentConnector();
    const conversation = new AgentConversation({
      currentConnector: () => agent.connector,
      buildChart: () => ({}) as ChartRequest,
      dispatchChange: () => Promise.reject(new Error('unused')),
      captureFence: () => () => null,
      logger: { warn: () => {} } as unknown as Logger,
      agentRunStaleTimeoutMs: 5,
      diagnostics: { emit: () => {} },
      now: () => 0,
      receiveHistory: () => {},
    });
    conversation.attach();
    const losses: AgentConversationEvents['conversation_lost'][] = [];
    conversation.events.on('conversation_lost', (event) => losses.push(event));
    try {
      const outcome = await conversation.sendMessage(
        MessageId('input-1'),
        'hello',
        undefined,
        () => {
          throw new Error('observer failed');
        },
      );
      await new Promise((resolve) => setTimeout(resolve, 25));
      conversation.reportDisconnected();

      expect(outcome).toMatchObject({
        status: 'not_sent',
        error: { message: 'observer failed' },
      });
      expect(agent.inputs).toEqual([]);
      expect(losses).toEqual([]);
    } finally {
      conversation.dispose();
    }
  });
});
