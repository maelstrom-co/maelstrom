import type { Orchestrator } from '@maelstrom-co/client';
import type { MaelstromExtension } from '@maelstrom-co/react';

/**
 * Gives shop components the surrounding Provider's Orchestrator, for client
 * state such as `agent.history` that the React hooks do not wrap.
 */
export const shopOrchestrator: MaelstromExtension<{
  /** Returns the Orchestrator of the surrounding shop Provider. */
  readonly useShopOrchestrator: () => Orchestrator;
}> = (context) => ({
  useShopOrchestrator: () => context.useMaelstromContext().orchestrator,
});
