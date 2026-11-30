import type { SessionHistoryEntry, SessionId } from '@maelstrom-co/protocol';

import { useShopHistory } from './use-shop-history';

/**
 * Lists the whole shop conversation, typed and voice turns alike: each
 * request, the assistant reply, the screen change it caused and any
 * message the app added.
 */
export function ShopHistoryPanel({
  sessionId,
}: {
  readonly sessionId: SessionId;
}) {
  const { entries, error } = useShopHistory(sessionId);

  return (
    <aside
      className="shop-history"
      aria-labelledby="shop-history-heading"
      data-testid="shop-history"
    >
      <h2 id="shop-history-heading" className="shop-history-heading">
        Conversation
      </h2>
      {error !== null && (
        <p className="shop-history-error" role="alert">
          {error}
        </p>
      )}
      {entries.length === 0 ? (
        <p className="shop-history-empty">
          Ask for something to start the conversation.
        </p>
      ) : (
        <ol className="shop-history-list">
          {entries.map((entry) => (
            <li
              key={`${entry.kind}:${entry.id}`}
              className="shop-history-entry"
              data-kind={entry.kind}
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
          <p className="shop-history-line" data-role="user">
            <span className="shop-history-speaker">You</span>
            {entry.userIntent}
          </p>
          {entry.assistantMessage ? (
            <p className="shop-history-line" data-role="assistant">
              <span className="shop-history-speaker">Assistant</span>
              {entry.assistantMessage}
            </p>
          ) : null}
          {entry.uiChange ? (
            <p className="shop-history-line" data-role="screen">
              <span className="shop-history-speaker">Screen</span>
              {entry.uiChange}
            </p>
          ) : null}
        </>
      );
    case 'injection':
      return (
        <p className="shop-history-line" data-role="assistant">
          <span className="shop-history-speaker">Assistant</span>
          {entry.content}
        </p>
      );
    default:
      return assertNever(entry);
  }
}

function assertNever(value: never): never {
  throw new Error(`Unhandled history entry: ${JSON.stringify(value)}`);
}
