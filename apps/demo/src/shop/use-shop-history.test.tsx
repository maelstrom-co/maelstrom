// @vitest-environment happy-dom

import type { EngineConnector } from '@maelstrom-co/client';
import {
  agentFinishedEvent,
  createMockAgentConnector,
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

import { shopOrchestrator } from './shop-orchestrator';

const m = createMaelstrom({ vessels: [] }).with(shopOrchestrator);

vi.doMock('./maelstrom', () => ({ shopM: m }));

const { SHOP_HISTORY_ERROR_COPY, useShopHistory } =
  await import('./use-shop-history');

const SESSION = SessionId('session-shop');

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('useShopHistory', () => {
  it('reads the history only once connected and again after every finished run', async () => {
    const reads = queuedReads();
    let openConnection = () => {};
    const connected = new Promise<void>((resolve) => {
      openConnection = resolve;
    });
    const view = await renderHistory(reads.getHistory, {
      connect: () => connected,
    });

    expect(view.connectionStatus()).toBe('connecting');
    expect(reads.getHistory).not.toHaveBeenCalled();

    await act(async () => {
      openConnection();
    });
    await view.waitForConnected();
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
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const reads = queuedReads();
    const view = await renderHistory(reads.getHistory);
    view.finishRun();

    await reads.resolve(1, [turn('input-2', 'newer')]);
    await reads.reject(0);

    expect(view.intents()).toEqual(['newer']);
    expect(view.error()).toBeNull();
    expect(warn).toHaveBeenCalledWith(
      '[shop-history] history read failed',
      { sessionId: SESSION, superseded: true },
      expect.any(Error),
    );
  });

  it('keeps the earlier entries and shows an error when a read fails, then clears it on the next success', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const reads = queuedReads();
    const view = await renderHistory(reads.getHistory);
    await reads.resolve(0, [turn('input-1', 'show my orders')]);

    view.finishRun();
    await reads.reject(1);

    expect(view.intents()).toEqual(['show my orders']);
    expect(view.error()).toBe(SHOP_HISTORY_ERROR_COPY);
    expect(warn).toHaveBeenCalledWith(
      '[shop-history] history read failed',
      { sessionId: SESSION, superseded: false },
      expect.any(Error),
    );

    view.finishRun();
    await reads.resolve(2, [
      turn('input-1', 'show my orders'),
      turn('input-2', 'show my cart'),
    ]);
    expect(view.error()).toBeNull();
    expect(view.intents()).toEqual(['show my orders', 'show my cart']);
  });

  it('reads again after a reconnect, replacing the entries and clearing the error', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const reads = queuedReads();
    const view = await renderHistory(reads.getHistory);
    await reads.resolve(0, [turn('input-1', 'show my orders')]);
    view.finishRun();
    await reads.reject(1);
    expect(view.error()).toBe(SHOP_HISTORY_ERROR_COPY);

    view.replaceConnector(
      createMockAgentConnector({ getHistory: reads.getHistory }).connector,
    );

    await waitFor(() => {
      expect(reads.pending).toHaveLength(3);
    });
    await reads.resolve(2, [
      turn('input-1', 'show my orders'),
      turn('input-2', 'show my cart'),
    ]);
    expect(view.intents()).toEqual(['show my orders', 'show my cart']);
    expect(view.error()).toBeNull();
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
  getHistory: EngineConnector['getHistory'],
  { connect }: { connect?: EngineConnector['connect'] } = {},
): Promise<{
  connectionStatus: () => string | undefined;
  waitForConnected: () => Promise<void>;
  intents: () => string[];
  error: () => string | null;
  finishRun: () => void;
  replaceConnector: (connector: EngineConnector) => void;
}> {
  const agent = createMockAgentConnector({
    getHistory,
    ...(connect ? { connect } : {}),
  });
  let latest: ReturnType<typeof useShopHistory> | null = null;
  let runCount = 0;

  function Probe() {
    latest = useShopHistory(SESSION);
    const connectionStatus = m.useMaelstrom((state) => state.connectionStatus);
    return <span data-testid="connection" data-status={connectionStatus} />;
  }

  function Harness({ connector }: { connector: EngineConnector }) {
    return (
      <m.Provider connector={connector} sessionId={SESSION}>
        <Probe />
      </m.Provider>
    );
  }

  const view = render(<Harness connector={agent.connector} />);
  const connectionStatus = () =>
    view.getByTestId('connection').dataset['status'];
  const waitForConnected = () =>
    waitFor(() => {
      expect(connectionStatus()).toBe('connected');
    });
  if (!connect) await waitForConnected();

  const current = () => {
    if (latest === null) throw new Error('expected a history result');
    return latest;
  };

  return {
    connectionStatus,
    waitForConnected,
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
    replaceConnector(connector) {
      view.rerender(<Harness connector={connector} />);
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
