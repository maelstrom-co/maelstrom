import { afterEach, describe, expect, it, mock } from 'bun:test';

import type { AgentHistorySnapshot } from '@maelstrom-co/client';
import type { MockAgentConnector } from '@maelstrom-co/client/_testing';
import {
  AGENT_WIRE_VERSION,
  MessageId,
  type SessionHistoryEntry,
  SessionId,
} from '@maelstrom-co/protocol';
import { act, cleanup, render, waitFor } from '@testing-library/react';

import { assertDefined } from './__tests__/assert-defined.js';
import { createMockAgentEngineConnector } from './__tests__/mock-connector.js';
import { testVessel } from './__tests__/test-vessel.fixture.js';
import { createMaelstrom } from './create-maelstrom.js';
import { vessel } from './vessel.js';

const entry = vessel(testVessel, () => null);

afterEach(() => cleanup());

describe('m.useAgentHistory()', () => {
  it('reads the history once mounted and follows the entries the agent pushes', async () => {
    const getHistory = mock(() =>
      Promise.resolve([historyTurn('input-1', 'hi', 'hello')]),
    );
    const view = await renderAgentHistory(
      createMockAgentEngineConnector({ getHistory }),
    );

    await waitFor(() => {
      expect(view.latest().status).toBe('ready');
    });
    expect(getHistory).toHaveBeenCalledTimes(1);
    expect(view.text()).toBe('ready|hi:hello');

    act(() => {
      view.agent.emit(historyEvent(historyTurn('input-2', 'find my order')));
    });
    expect(view.text()).toBe('ready|hi:hello,find my order:');

    act(() => {
      view.agent.emit(
        historyEvent(historyTurn('input-2', 'find my order', 'ORD-10455')),
      );
    });
    expect(view.text()).toBe('ready|hi:hello,find my order:ORD-10455');
  });

  it('shows the read failure with the error', async () => {
    const failure = new Error('history unavailable');
    const view = await renderAgentHistory(
      createMockAgentEngineConnector({
        getHistory: () => Promise.reject(failure),
      }),
    );

    await waitFor(() => {
      expect(view.latest().status).toBe('error');
    });
    expect(view.latest().error).toBe(failure);
    expect(view.latest().entries).toEqual([]);
  });

  it('returns the slice the selector picks', async () => {
    const m = createMaelstrom({ vessels: [entry] });
    const agent = createMockAgentEngineConnector({
      getHistory: () => Promise.resolve([historyTurn('input-1', 'hi')]),
    });
    const seen: { entries: readonly SessionHistoryEntry[] } = { entries: [] };

    function EntriesView() {
      const entries = m.useAgentHistory((history) => history.entries);
      seen.entries = entries;
      return <output>{entries.length}</output>;
    }

    const view = render(
      <m.Provider connector={agent.connector}>
        <EntriesView />
      </m.Provider>,
    );
    await waitFor(() => {
      expect(view.getByRole('status').textContent).toBe('1');
    });

    act(() => {
      agent.emit(historyEvent(historyTurn('input-2', 'more')));
    });
    expect(view.getByRole('status').textContent).toBe('2');
    expect(seen.entries).toEqual([
      historyTurn('input-1', 'hi'),
      historyTurn('input-2', 'more'),
    ]);
  });
});

async function renderAgentHistory(agent: MockAgentConnector) {
  const m = createMaelstrom({ vessels: [entry] });
  let latest: AgentHistorySnapshot | null = null;

  function AgentHistoryView() {
    const history = m.useAgentHistory();
    const connectionStatus = m.useMaelstrom((state) => state.connectionStatus);
    latest = history;
    return (
      <output data-connection={connectionStatus}>
        {`${history.status}|${history.entries.map(describeEntry).join(',')}`}
      </output>
    );
  }

  const view = render(
    <m.Provider connector={agent.connector}>
      <AgentHistoryView />
    </m.Provider>,
  );
  await waitFor(() => {
    expect(view.getByRole('status').dataset['connection']).toBe('connected');
  });

  return {
    agent,
    latest: () => {
      assertDefined(latest);
      return latest;
    },
    text: () => view.getByRole('status').textContent,
  };
}

function describeEntry(entry: SessionHistoryEntry): string {
  return entry.kind === 'turn'
    ? `${entry.userIntent}:${entry.assistantMessage ?? ''}`
    : entry.kind;
}

function historyTurn(
  id: string,
  userIntent: string,
  assistantMessage?: string,
): SessionHistoryEntry {
  return {
    kind: 'turn',
    id: MessageId(id),
    sessionId: SessionId('session-1'),
    timestamp: 1,
    userIntent,
    ...(assistantMessage === undefined ? {} : { assistantMessage }),
  };
}

function historyEvent(entry: SessionHistoryEntry) {
  return { type: 'history', version: AGENT_WIRE_VERSION, entry } as const;
}
