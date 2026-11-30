import type { SessionHistoryEntry, SessionId } from '@maelstrom-co/protocol';
import { useCallback, useEffect, useRef, useState } from 'react';

import { shopM } from './maelstrom';

/** The shop conversation as the Engine last reported it. */
export interface ShopHistory {
  readonly entries: readonly SessionHistoryEntry[];
  readonly error: string | null;
}

/** Shown when a history read fails. The earlier entries stay on screen. */
export const SHOP_HISTORY_ERROR_COPY = 'Could not refresh the conversation.';

/**
 * Reads the shop conversation once the connection is up and again after
 * every finished Agent Run, typed or voice. Only the newest read may
 * update the result, so a slow earlier read never replaces a newer one.
 */
export function useShopHistory(sessionId: SessionId): ShopHistory {
  const orchestrator = shopM.useShopOrchestrator();
  const connectionStatus = shopM.useMaelstrom(
    (state) => state.connectionStatus,
  );
  const [history, setHistory] = useState<ShopHistory>(EMPTY_HISTORY);
  const latestReadRef = useRef(0);

  const refresh = useCallback(() => {
    const read = ++latestReadRef.current;
    orchestrator.getHistory(sessionId).then(
      (entries) => {
        if (read !== latestReadRef.current) return;
        setHistory({ entries, error: null });
      },
      () => {
        if (read !== latestReadRef.current) return;
        setHistory((previous) => ({
          entries: previous.entries,
          error: SHOP_HISTORY_ERROR_COPY,
        }));
      },
    );
  }, [orchestrator, sessionId]);

  useEffect(() => {
    if (connectionStatus === 'connected') refresh();
  }, [connectionStatus, refresh]);

  useEffect(
    () => () => {
      latestReadRef.current += 1;
    },
    [],
  );

  shopM.useAgentEvent('finished', refresh);

  return history;
}

const EMPTY_HISTORY: ShopHistory = { entries: [], error: null };
