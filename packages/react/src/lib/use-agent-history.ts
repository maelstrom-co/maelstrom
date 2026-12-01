import type { AgentHistorySnapshot } from '@maelstrom-co/client';
import { useMemo } from 'react';

import type { MaelstromContextPair } from './context.js';
import { useStoreSelector } from './use-store-selector.js';

/**
 * Creates the `m.useAgentHistory()` hook. It re-renders the component whenever
 * the agent history of the Provider's Orchestrator, or the selected slice of
 * it, changes.
 */
export function createUseAgentHistory(contextPair: MaelstromContextPair) {
  const { useMaelstromContext } = contextPair;

  function useAgentHistory(): AgentHistorySnapshot;
  function useAgentHistory<T>(
    selector: (history: AgentHistorySnapshot) => T,
  ): T;
  function useAgentHistory<T>(
    selector?: (history: AgentHistorySnapshot) => T,
  ): AgentHistorySnapshot | T {
    const { orchestrator } = useMaelstromContext();
    const stores = useMemo(() => [orchestrator.agent.history], [orchestrator]);

    return useStoreSelector(
      stores,
      () => orchestrator.agent.history.state,
      selector,
    );
  }

  return useAgentHistory;
}
