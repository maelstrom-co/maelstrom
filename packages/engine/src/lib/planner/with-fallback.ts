import { err, isErr, isOk } from '@maelstrom-co/protocol';

import type { InstrumentAttributes } from './instrument.js';
import { stageName } from './instrument.js';
import type { Deferred, Stage, StageContext } from './stage.js';
import { attributeDeferral, isDeferred } from './stage.js';

/**
 * Runs `primary`, and runs `fallback` with the same input and context only
 * when `primary` returns a `Deferred`. Candidates and `EngineError`s from
 * `primary` are returned unchanged, so a real failure is never masked by a
 * second attempt.
 *
 * Each hand-off is logged with the deferral's `reason`, `source` and `code`
 * and emitted as a `planner.deferred` instrument event. A deferral without a
 * `source` is reported under the primary's `named()` label, when it has
 * one. A deferral returned by `fallback` without a `source` is likewise
 * attributed to the fallback's `named()` label and returned without being
 * recorded as a hand-off.
 *
 * The two run one after the other: on deferral the latencies add up. Both
 * stages share the request's signal and must honour it.
 *
 * @example
 * ```ts
 * // `modelPlanner` is any `Planner`, for example one that calls a model.
 * const planner = withFallback(
 *   pipeline(selectVessels, arrangeLayout),
 *   modelPlanner,
 * );
 * ```
 */
export function withFallback<In, Out>(
  primary: Stage<In, Out>,
  fallback: Stage<In, Out>,
): Stage<In, Out> {
  return async (input, ctx) => {
    const result = await primary(input, ctx);
    if (isOk(result) || !isDeferred(result.error)) return result;
    recordHandOff(attributeDeferral(result.error, stageName(primary)), ctx);
    const fallbackResult = await fallback(input, ctx);
    return isErr(fallbackResult) && isDeferred(fallbackResult.error)
      ? err(attributeDeferral(fallbackResult.error, stageName(fallback)))
      : fallbackResult;
  };
}

function recordHandOff(deferral: Deferred, ctx: StageContext): void {
  const { reason, source, code } = deferral;
  ctx.logger.info('Planner stage deferred, running fallback', {
    messageId: ctx.origin.messageId,
    reason,
    ...(source === undefined ? {} : { source }),
    ...(code === undefined ? {} : { code }),
  });
  const attributes: InstrumentAttributes = {
    'maelstrom.request_id': ctx.origin.messageId,
    'maelstrom.session_id': ctx.origin.sessionId,
    'maelstrom.deferral.reason': reason,
    ...(source === undefined ? {} : { 'maelstrom.deferral.source': source }),
    ...(code === undefined ? {} : { 'maelstrom.deferral.code': code }),
  };
  ctx.instrument.event('planner.deferred', attributes);
}
