// @vitest-environment happy-dom

import {
  agentFinishedEvent,
  createMockAgentConnector,
  type MockAgentConnector,
} from '@maelstrom-co/client/_testing';
import {
  MessageId,
  RunId,
  type SessionHistoryEntry,
  SessionId,
} from '@maelstrom-co/protocol';
import { createMaelstrom } from '@maelstrom-co/react';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const m = createMaelstrom({ vessels: [] }).with((context) => ({
  useShopOrchestrator: () => context.useMaelstromContext().orchestrator,
}));

vi.doMock('./maelstrom', () => ({ shopM: m }));

const { SHOP_HISTORY_ERROR_COPY, useShopHistory } =
  await import('./use-shop-history');

const SESSION = SessionId('session-shop');

afterEach(cleanup);

describe('useShopHistory', () => {
  it('reads the history once connected and again after every finished run', async () => {
    const reads = queuedReads();
    const view = await renderHistory(reads.getHistory);

    expect(reads.pending).toHaveLength(1);
    expect(reads.getHistory).toHaveBeenLastCalledWith(SESSION);
    await reads.resolve(0, [turn('input-1', 'show my orders')]);
    expect(view.intents()).toEqual(['show my orders']);

    view.finishRun();
    expect(reads.pending).toHaveLength(2);
    await reads.resolve(1, [
      turn('input-1', 'show my orders'),
      turn('input-2', 'show my cart'),
    ]);
    expect(view.intents()).toEqual(['show my orders', 'show my cart']);
    expect(view.error()).toBeNull();
  });

  it('never lets a slow earlier read overwrite a newer one', async () => {
    const reads = queuedReads();
    const view = await renderHistory(reads.getHistory);
    view.finishRun();
    expect(reads.pending).toHaveLength(2);

    await reads.resolve(1, [turn('input-2', 'newer')]);
    await reads.resolve(0, [turn('input-1', 'older')]);

    expect(view.intents()).toEqual(['newer']);
  });

  it('ignores a slow earlier read that fails after a newer one succeeded', async () => {
    const reads = queuedReads();
    const view = await renderHistory(reads.getHistory);
    view.finishRun();

    await reads.resolve(1, [turn('input-2', 'newer')]);
    await reads.reject(0);

    expect(view.intents()).toEqual(['newer']);
    expect(view.error()).toBeNull();
  });

  it('keeps the earlier entries and shows an error when a read fails, then clears it on the next success', async () => {
    const reads = queuedReads();
    const view = await renderHistory(reads.getHistory);
    await reads.resolve(0, [turn('input-1', 'show my orders')]);

    view.finishRun();
    await reads.reject(1);

    expect(view.intents()).toEqual(['show my orders']);
    expect(view.error()).toBe(SHOP_HISTORY_ERROR_COPY);

    view.finishRun();
    await reads.resolve(2, [
      turn('input-1', 'show my orders'),
      turn('input-2', 'show my cart'),
    ]);
    expect(view.error()).toBeNull();
    expect(view.intents()).toEqual(['show my orders', 'show my cart']);
  });
});

type HistoryRead = {
  resolve: (entries: readonly SessionHistoryEntry[]) => void;
  reject: (error: Error) => void;
};

function queuedReads() {
  const pending: HistoryRead[] = [];
  const getHistory = vi.fn(
    () =>
      new Promise<readonly SessionHistoryEntry[]>((resolve, reject) => {
        pending.push({ resolve, reject });
      }),
  );
  return {
    pending,
    getHistory,
    async resolve(index: number, entries: readonly SessionHistoryEntry[]) {
      await act(async () => {
        readAt(pending, index).resolve(entries);
      });
    },
    async reject(index: number) {
      await act(async () => {
        readAt(pending, index).reject(new Error('history unavailable'));
      });
    },
  };
}

async function renderHistory(
  getHistory: (sessionId: SessionId) => Promise<readonly SessionHistoryEntry[]>,
): Promise<{
  agent: MockAgentConnector;
  intents: () => string[];
  error: () => string | null;
  finishRun: () => void;
}> {
  const agent = createMockAgentConnector({ getHistory });
  let latest: ReturnType<typeof useShopHistory> | null = null;
  let runCount = 0;

  function Probe() {
    latest = useShopHistory(SESSION);
    const connectionStatus = m.useMaelstrom((state) => state.connectionStatus);
    return <span data-testid="connection" data-status={connectionStatus} />;
  }

  const view = render(
    <m.Provider connector={agent.connector} sessionId={SESSION}>
      <Probe />
    </m.Provider>,
  );
  await waitFor(() => {
    expect(view.getByTestId('connection').dataset['status']).toBe('connected');
  });

  const current = () => {
    if (latest === null) throw new Error('expected a history result');
    return latest;
  };

  return {
    agent,
    intents: () =>
      current().entries.map((entry) =>
        entry.kind === 'turn' ? entry.userIntent : entry.content,
      ),
    error: () => current().error,
    finishRun() {
      runCount += 1;
      act(() => {
        agent.emit(
          agentFinishedEvent(RunId(`run-${runCount}`), { reply: 'Done.' }),
        );
      });
    },
  };
}

function readAt(pending: HistoryRead[], index: number): HistoryRead {
  const read = pending[index];
  if (read === undefined) throw new Error(`expected history read ${index}`);
  return read;
}

function turn(id: string, userIntent: string): SessionHistoryEntry {
  return {
    kind: 'turn',
    id: MessageId(id),
    sessionId: SESSION,
    timestamp: 1,
    userIntent,
  };
}
