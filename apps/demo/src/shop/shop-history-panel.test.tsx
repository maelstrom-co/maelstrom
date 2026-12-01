// @vitest-environment happy-dom

import type { EngineConnector } from '@maelstrom-co/client';
import {
  agentAcceptedEvent,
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
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { shopOrchestrator } from './shop-orchestrator';

const m = createMaelstrom({ vessels: [] }).with(shopOrchestrator);

vi.doMock('./maelstrom', () => ({ shopM: m }));

const { ShopHistoryPanel } = await import('./shop-history-panel');
const { SHOP_HISTORY_ERROR_COPY } = await import('./use-shop-history');

const SESSION = SessionId('session-shop');

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ShopHistoryPanel', () => {
  it('shows an empty state, then every turn with its reply, screen note and injected message', async () => {
    let history: readonly SessionHistoryEntry[] = [];
    const view = await renderPanel(() => Promise.resolve(history));

    expect(view.panel().getByText(EMPTY_COPY)).toBeTruthy();
    expect(view.panel().queryByRole('list')).toBeNull();

    history = [
      turn('input-1', 'show my last order', {
        assistantMessage: 'Here is order ORD-10455.',
        uiChange: 'Showed orders for "show my last order".',
      }),
      injection('note-1', 'Your order ships tomorrow.'),
      turn('input-2', 'never mind'),
    ];
    view.finishRun(RunId('run-1'));

    await waitFor(() => {
      expect(view.panel().getAllByRole('listitem')).toHaveLength(3);
    });
    const [first, second, third] = view.panel().getAllByRole('listitem');
    expect(lines(first)).toEqual([
      ['user', 'Youshow my last order'],
      ['assistant', 'AssistantHere is order ORD-10455.'],
      ['screen', 'ScreenShowed orders for "show my last order".'],
    ]);
    expect(lines(second)).toEqual([
      ['assistant', 'AssistantYour order ships tomorrow.'],
    ]);
    expect(lines(third)).toEqual([['user', 'Younever mind']]);
    expect(view.panel().queryByText(EMPTY_COPY)).toBeNull();
    expect(
      screen.getByRole('complementary', { name: 'Conversation' }),
    ).toBeTruthy();
  });

  it('shows a voice turn exactly like a typed one once its run finishes', async () => {
    const history: SessionHistoryEntry[] = [];
    const getHistory = vi.fn(() => Promise.resolve([...history]));
    const view = await renderPanel(getHistory);

    for (const [index, source] of (['text', 'voice'] as const).entries()) {
      const text = `show order ${index}`;
      const inputId = await view.send(text, source);
      expect(view.agent.inputs.at(-1)).toMatchObject({ source, text });
      history.push(
        turn(inputId, text, {
          assistantMessage: `Order ${index} is on screen.`,
          uiChange: `Showed orders for "${text}".`,
        }),
      );
      const runId = RunId(`run-${index}`);
      act(() => {
        view.agent.emit(agentAcceptedEvent(inputId, runId));
      });
      view.finishRun(runId);
    }

    await waitFor(() => {
      expect(view.panel().getAllByRole('listitem')).toHaveLength(2);
    });
    const [typed, spoken] = view.panel().getAllByRole('listitem');
    expect(lines(spoken)).toEqual([
      ['user', 'Youshow order 1'],
      ['assistant', 'AssistantOrder 1 is on screen.'],
      ['screen', 'ScreenShowed orders for "show order 1".'],
    ]);
    expect(lines(typed)).toEqual([
      ['user', 'Youshow order 0'],
      ['assistant', 'AssistantOrder 0 is on screen.'],
      ['screen', 'ScreenShowed orders for "show order 0".'],
    ]);
    expect(getHistory).toHaveBeenLastCalledWith(SESSION);
  });

  it('leaves out the user line of a turn without input and hides a turn with nothing to show', async () => {
    let history: readonly SessionHistoryEntry[] = [turn('layout-1', '')];
    const getHistory = vi.fn(() => Promise.resolve(history));
    const view = await renderPanel(getHistory);

    await waitFor(() => {
      expect(getHistory).toHaveBeenCalledOnce();
    });
    await act(async () => {});
    expect(view.panel().getByText(EMPTY_COPY)).toBeTruthy();
    expect(view.panel().queryByRole('list')).toBeNull();

    history = [
      turn('layout-1', ''),
      turn('layout-2', '', { uiChange: 'Rearranged the screen.' }),
    ];
    view.finishRun(RunId('run-1'));

    await waitFor(() => {
      expect(view.panel().getAllByRole('listitem')).toHaveLength(1);
    });
    const [item] = view.panel().getAllByRole('listitem');
    expect(lines(item)).toEqual([['screen', 'ScreenRearranged the screen.']]);
  });

  it('shows the error beside the earlier turns when a refresh fails, and clears it on the next success', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const getHistory = vi
      .fn<EngineConnector['getHistory']>()
      .mockResolvedValueOnce([turn('input-1', 'show my orders')])
      .mockRejectedValueOnce(new Error('history unavailable'))
      .mockResolvedValueOnce([
        turn('input-1', 'show my orders'),
        turn('input-2', 'show my cart'),
      ]);
    const view = await renderPanel(getHistory);
    await waitFor(() => {
      expect(view.panel().getAllByRole('listitem')).toHaveLength(1);
    });

    view.finishRun(RunId('run-1'));

    await waitFor(() => {
      expect(view.panel().getByRole('alert').textContent).toBe(
        SHOP_HISTORY_ERROR_COPY,
      );
    });
    const [kept] = view.panel().getAllByRole('listitem');
    expect(lines(kept)).toEqual([['user', 'Youshow my orders']]);

    view.finishRun(RunId('run-2'));

    await waitFor(() => {
      expect(view.panel().getAllByRole('listitem')).toHaveLength(2);
    });
    expect(view.panel().queryByRole('alert')).toBeNull();
  });

  it('follows the newest turn while the reader is at the bottom and stays put once they scroll up', async () => {
    let history: readonly SessionHistoryEntry[] = [
      turn('input-1', 'show my orders'),
    ];
    const view = await renderPanel(() => Promise.resolve(history));
    await waitFor(() => {
      expect(view.panel().getAllByRole('listitem')).toHaveLength(1);
    });
    const list = view.panel().getByRole('list');
    let scrollHeight = 400;
    Object.defineProperty(list, 'scrollHeight', {
      configurable: true,
      get: () => scrollHeight,
    });
    Object.defineProperty(list, 'clientHeight', {
      configurable: true,
      value: 100,
    });
    list.scrollTop = 300;
    fireEvent.scroll(list);

    history = [...history, turn('input-2', 'show my cart')];
    scrollHeight = 520;
    view.finishRun(RunId('run-1'));
    await waitFor(() => {
      expect(view.panel().getAllByRole('listitem')).toHaveLength(2);
    });
    expect(list.scrollTop).toBe(520);

    list.scrollTop = 0;
    fireEvent.scroll(list);
    history = [...history, turn('input-3', 'show the catalog')];
    scrollHeight = 640;
    view.finishRun(RunId('run-2'));
    await waitFor(() => {
      expect(view.panel().getAllByRole('listitem')).toHaveLength(3);
    });
    expect(list.scrollTop).toBe(0);
  });

  it('follows a reply that fills in a turn already on screen', async () => {
    let history: readonly SessionHistoryEntry[] = [
      turn('input-1', 'show my orders'),
    ];
    const view = await renderPanel(() => Promise.resolve(history));
    await waitFor(() => {
      expect(view.panel().getAllByRole('listitem')).toHaveLength(1);
    });
    const list = view.panel().getByRole('list');
    let scrollHeight = 400;
    Object.defineProperty(list, 'scrollHeight', {
      configurable: true,
      get: () => scrollHeight,
    });
    Object.defineProperty(list, 'clientHeight', {
      configurable: true,
      value: 100,
    });
    list.scrollTop = 300;
    fireEvent.scroll(list);

    history = [
      turn('input-1', 'show my orders', {
        assistantMessage: 'Here are your orders.',
      }),
    ];
    scrollHeight = 460;
    view.finishRun(RunId('run-1'));
    await waitFor(() => {
      expect(view.panel().getByText('Here are your orders.')).toBeTruthy();
    });
    expect(list.scrollTop).toBe(460);
  });
});

const EMPTY_COPY = 'Ask for something to start the conversation.';

async function renderPanel(getHistory: EngineConnector['getHistory']): Promise<{
  agent: MockAgentConnector;
  panel: () => ReturnType<typeof within>;
  finishRun: (runId: RunId) => void;
  send: (text: string, source: 'text' | 'voice') => Promise<MessageId>;
}> {
  const agent = createMockAgentConnector({ getHistory });
  let sendMessage: ReturnType<typeof m.useAgentRun>['sendMessage'] | null =
    null;

  function SendProbe() {
    sendMessage = m.useAgentRun().sendMessage;
    const connectionStatus = m.useMaelstrom((state) => state.connectionStatus);
    return <span data-testid="connection" data-status={connectionStatus} />;
  }

  const view = render(
    <m.Provider connector={agent.connector} sessionId={SESSION}>
      <SendProbe />
      <ShopHistoryPanel sessionId={SESSION} />
    </m.Provider>,
  );
  await waitFor(() => {
    expect(view.getByTestId('connection').dataset['status']).toBe('connected');
  });

  return {
    agent,
    panel: () => within(view.getByTestId('shop-history')),
    finishRun(runId) {
      act(() => {
        agent.emit(agentFinishedEvent(runId, { reply: 'Done.' }));
      });
    },
    async send(text, source) {
      let inputId: MessageId | undefined;
      await act(async () => {
        if (sendMessage === null) throw new Error('expected sendMessage');
        inputId = sendMessage(text, { source }).inputId;
      });
      if (inputId === undefined) throw new Error('expected an input id');
      return inputId;
    },
  };
}

function turn(
  id: string,
  userIntent: string,
  extra: { assistantMessage?: string; uiChange?: string } = {},
): SessionHistoryEntry {
  return {
    kind: 'turn',
    id: MessageId(id),
    sessionId: SESSION,
    timestamp: 1,
    userIntent,
    ...extra,
  };
}

function injection(id: string, content: string): SessionHistoryEntry {
  return {
    kind: 'injection',
    id: MessageId(id),
    sessionId: SESSION,
    timestamp: 2,
    content,
  };
}

function lines(item: HTMLElement | undefined): string[][] {
  return [...(item?.querySelectorAll<HTMLElement>('p') ?? [])].map((line) => [
    line.dataset['role'] ?? '',
    line.textContent ?? '',
  ]);
}
