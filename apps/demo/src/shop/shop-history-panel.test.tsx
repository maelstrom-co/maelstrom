// @vitest-environment happy-dom

import type { EngineConnector } from '@maelstrom-co/client';
import {
  createMockAgentConnector,
  type MockAgentConnector,
} from '@maelstrom-co/client/_testing';
import {
  AGENT_WIRE_VERSION,
  MessageId,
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
const { SHOP_HISTORY_ERROR_COPY } = await import('./shop-history-panel');

const SESSION = SessionId('session-shop');

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ShopHistoryPanel', () => {
  it('shows an empty state, then the session history and every turn the engine pushes', async () => {
    const view = await renderPanel(() => Promise.resolve([]));

    expect(view.panel().getByText(EMPTY_COPY)).toBeTruthy();
    expect(view.panel().queryByRole('list')).toBeNull();

    view.push(
      turn('input-1', 'show my last order', {
        assistantMessage: 'Here is order ORD-10455.',
        uiChange: 'Showed orders for "show my last order".',
      }),
      injection('note-1', 'Your order ships tomorrow.'),
      turn('input-2', 'never mind'),
    );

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

  it('lists the turns the session already has when it connects', async () => {
    const getHistory = vi.fn(() =>
      Promise.resolve([turn('input-1', 'show my orders')]),
    );
    const view = await renderPanel(getHistory);

    await waitFor(() => {
      expect(view.panel().getAllByRole('listitem')).toHaveLength(1);
    });
    expect(getHistory).toHaveBeenCalledWith(SESSION);
  });

  it('shows typed and voice input when the run starts and the reply while it streams', async () => {
    const view = await renderPanel(() => Promise.resolve([]));

    for (const [index, source] of (['text', 'voice'] as const).entries()) {
      const text = `show order ${index}`;
      const inputId = await view.send(text, source);
      expect(view.agent.inputs.at(-1)).toMatchObject({ source, text });

      view.push(turn(inputId, text));
      await waitFor(() => {
        expect(view.panel().getAllByRole('listitem')).toHaveLength(index + 1);
      });
      expect(lines(view.panel().getAllByRole('listitem').at(-1))).toEqual([
        ['user', `You${text}`],
      ]);

      view.push(turn(inputId, text, { assistantMessage: `Order ${index}` }));
      await waitFor(() => {
        expect(view.panel().getByText(`Order ${index}`)).toBeTruthy();
      });
      view.push(
        turn(inputId, text, { assistantMessage: `Order ${index} is shown.` }),
      );
      await waitFor(() => {
        expect(lines(view.panel().getAllByRole('listitem').at(-1))).toEqual([
          ['user', `You${text}`],
          ['assistant', `AssistantOrder ${index} is shown.`],
        ]);
      });
    }
    expect(view.panel().getAllByRole('listitem')).toHaveLength(2);
  });

  it('leaves out the user line of a turn without input and hides a turn with nothing to show', async () => {
    const getHistory = vi.fn(() => Promise.resolve([turn('layout-1', '')]));
    const view = await renderPanel(getHistory);

    await waitFor(() => {
      expect(getHistory).toHaveBeenCalledOnce();
    });
    await act(async () => {});
    expect(view.panel().getByText(EMPTY_COPY)).toBeTruthy();
    expect(view.panel().queryByRole('list')).toBeNull();

    view.push(turn('layout-2', '', { uiChange: 'Rearranged the screen.' }));

    await waitFor(() => {
      expect(view.panel().getAllByRole('listitem')).toHaveLength(1);
    });
    const [item] = view.panel().getAllByRole('listitem');
    expect(lines(item)).toEqual([['screen', 'ScreenRearranged the screen.']]);
  });

  it('shows the error when the history read fails and still lists pushed turns', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const view = await renderPanel(() =>
      Promise.reject(new Error('history unavailable')),
    );

    await waitFor(() => {
      expect(view.panel().getByRole('alert').textContent).toBe(
        SHOP_HISTORY_ERROR_COPY,
      );
    });

    view.push(turn('input-1', 'show my orders'));

    await waitFor(() => {
      expect(view.panel().getAllByRole('listitem')).toHaveLength(1);
    });
    expect(view.panel().getByRole('alert')).toBeTruthy();
  });

  it('follows the newest turn while the reader is at the bottom and stays put once they scroll up', async () => {
    const view = await renderPanel(() =>
      Promise.resolve([turn('input-1', 'show my orders')]),
    );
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

    scrollHeight = 520;
    view.push(turn('input-2', 'show my cart'));
    await waitFor(() => {
      expect(view.panel().getAllByRole('listitem')).toHaveLength(2);
    });
    expect(list.scrollTop).toBe(520);

    list.scrollTop = 0;
    fireEvent.scroll(list);
    scrollHeight = 640;
    view.push(turn('input-3', 'show the catalog'));
    await waitFor(() => {
      expect(view.panel().getAllByRole('listitem')).toHaveLength(3);
    });
    expect(list.scrollTop).toBe(0);
  });

  it('follows a reply that fills in a turn already on screen', async () => {
    const view = await renderPanel(() =>
      Promise.resolve([turn('input-1', 'show my orders')]),
    );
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

    scrollHeight = 460;
    view.push(
      turn('input-1', 'show my orders', {
        assistantMessage: 'Here are your orders.',
      }),
    );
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
  push: (...entries: SessionHistoryEntry[]) => void;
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
      <ShopHistoryPanel />
    </m.Provider>,
  );
  await waitFor(() => {
    expect(view.getByTestId('connection').dataset['status']).toBe('connected');
  });

  return {
    agent,
    panel: () => within(view.getByTestId('shop-history')),
    push(...entries) {
      act(() => {
        for (const entry of entries)
          agent.emit({ type: 'history', version: AGENT_WIRE_VERSION, entry });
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
  id: string | MessageId,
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
