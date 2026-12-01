import type { SessionHistoryEntry } from '@maelstrom-co/protocol';
import { useStore } from '@tanstack/react-store';
import { useLayoutEffect, useRef } from 'react';

import { shopM } from './maelstrom';

/** Shown when the history read fails. Turns the engine pushes still appear. */
export const SHOP_HISTORY_ERROR_COPY = 'Could not load the conversation.';

/**
 * Lists the shop conversation live, typed and voice turns alike: each request
 * as soon as its run starts, the assistant reply as it streams, the screen
 * change it caused and any assistant message stored in the session.
 */
export function ShopHistoryPanel() {
  const orchestrator = shopM.useShopOrchestrator();
  const entries = useStore(
    orchestrator.agent.history,
    (state) => state.entries,
  );
  const failed = useStore(
    orchestrator.agent.history,
    (state) => state.status === 'error',
  );
  const visibleEntries = entries.filter(hasVisibleLine);
  const listRef = useRef<HTMLOListElement>(null);
  const followNewestRef = useRef(true);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (list && followNewestRef.current) list.scrollTop = list.scrollHeight;
  }, [entries]);

  return (
    <aside
      className="shop-history"
      aria-labelledby="shop-history-heading"
      data-testid="shop-history"
    >
      <h2 id="shop-history-heading" className="shop-history-heading">
        Conversation
      </h2>
      {failed && (
        <p className="shop-history-error" role="alert">
          {SHOP_HISTORY_ERROR_COPY}
        </p>
      )}
      {visibleEntries.length === 0 ? (
        <p className="shop-history-empty">
          Ask for something to start the conversation.
        </p>
      ) : (
        <ol
          ref={listRef}
          className="shop-history-list"
          onScroll={(event) => {
            followNewestRef.current = isNearBottom(event.currentTarget);
          }}
        >
          {visibleEntries.map((entry) => (
            <li
              key={`${entry.kind}:${entry.id}`}
              className="shop-history-entry"
            >
              <HistoryEntry entry={entry} />
            </li>
          ))}
        </ol>
      )}
    </aside>
  );
}

function HistoryEntry({ entry }: { readonly entry: SessionHistoryEntry }) {
  switch (entry.kind) {
    case 'turn':
      return (
        <>
          {entry.userIntent ? (
            <HistoryLine speaker="user" text={entry.userIntent} />
          ) : null}
          {entry.assistantMessage ? (
            <HistoryLine speaker="assistant" text={entry.assistantMessage} />
          ) : null}
          {entry.uiChange ? (
            <HistoryLine speaker="screen" text={entry.uiChange} />
          ) : null}
        </>
      );
    case 'injection':
      return <HistoryLine speaker="assistant" text={entry.content} />;
    default:
      return assertNever(entry);
  }
}

function HistoryLine({
  speaker,
  text,
}: {
  readonly speaker: HistorySpeaker;
  readonly text: string;
}) {
  return (
    <p className="shop-history-line" data-role={speaker}>
      <span className="shop-history-speaker">{SPEAKER_LABEL[speaker]}</span>
      {text}
    </p>
  );
}

// A turn's user intent is empty when no user input started it, such as a chart
// resize recorded before the Agent Session opened.
function hasVisibleLine(entry: SessionHistoryEntry): boolean {
  return (
    entry.kind === 'injection' ||
    Boolean(entry.userIntent || entry.assistantMessage || entry.uiChange)
  );
}

function isNearBottom(list: HTMLElement): boolean {
  return (
    list.scrollHeight - list.scrollTop - list.clientHeight <=
    NEAR_BOTTOM_TOLERANCE_PX
  );
}

function assertNever(value: never): never {
  throw new Error(`Unhandled history entry: ${JSON.stringify(value)}`);
}

type HistorySpeaker = 'user' | 'assistant' | 'screen';

const SPEAKER_LABEL: Readonly<Record<HistorySpeaker, string>> = {
  user: 'You',
  assistant: 'Assistant',
  screen: 'Screen',
};

const NEAR_BOTTOM_TOLERANCE_PX = 16;
