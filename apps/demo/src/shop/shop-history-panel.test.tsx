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
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const m = createMaelstrom({ vessels: [] }).with((context) => ({
  useShopOrchestrator: () => context.useMaelstromContext().orchestrator,
}));

vi.doMock('./maelstrom', () => ({ shopM: m }));

const { ShopHistoryPanel } = await import('./shop-history-panel');

const SESSION = SessionId('session-shop');

afterEach(cleanup);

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
    expect(spoken?.innerHTML.replaceAll('1', '0')).toBe(typed?.innerHTML);
    expect(getHistory).toHaveBeenLastCalledWith(SESSION);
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
