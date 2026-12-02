import type { ChartRequest } from '@maelstrom-co/protocol';

import type { ScreenChangeBatchGoal } from './screen-change-batch.js';

/** How {@link buildScreenChangeRequest} builds a request. */
export interface ScreenChangeRequestOptions {
  /**
   * Leaves `skipReply` off so the Planner writes a reply. Omitted or `false`
   * sets `skipReply: true`.
   */
  readonly reply?: boolean;
}

/**
 * Builds the Planner request for one batch of Screen Change goals from a
 * Chart snapshot. Any client-sent `skipReply` is removed and, unless
 * `options.reply` is `true`, replaced with `skipReply: true`.
 * `updateReasons` is replaced with one `user_intent` reason per goal, in
 * order, carrying its reason id, goal and referents. Tool call ids stay out
 * of the request.
 */
export function buildScreenChangeRequest(
  chart: ChartRequest,
  goals: readonly ScreenChangeBatchGoal[],
  options: ScreenChangeRequestOptions = {},
): ChartRequest {
  const { skipReply: _skipReply, ...snapshot } = chart;
  return {
    ...snapshot,
    context: {
      ...snapshot.context,
      updateReasons: goals.map(({ reasonId, goal, referents }) => ({
        type: 'user_intent' as const,
        id: reasonId,
        intent: goal,
        ...(referents === undefined ? {} : { referents }),
      })),
    },
    ...(options.reply === true ? {} : { skipReply: true }),
  };
}
