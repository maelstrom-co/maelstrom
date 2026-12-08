import { named, pipeline, withFallback } from '@maelstrom-co/engine';
import {
  asReplyRequiredPlanner,
  buildJevKeepLayoutPlanner,
  createTypeSafeClient,
  type JevCall,
  type TypeSafeClientOptions,
} from '@maelstrom-co/planner-jev/_internal';

import type { PlannerEvalPlugin } from '../../core/plugin.js';
import { TYPESAFE_ENV, typesafeSettings } from '../jev/typesafe-settings.js';

/** The full-planner arm name of the keep-layout tier composed in front of the fallback planner. */
export const KEEP_LAYOUT_ARM = 'jev-keep-layout';

/** The stage name the {@link KEEP_LAYOUT_ARM} arm records for the keep-layout tier. */
export const KEEP_LAYOUT_STAGE = 'jevKeepLayout';

/** What {@link keepLayoutPluginWith} takes: TypeSafe settings, for tests that script the transport. */
export interface KeepLayoutPluginOptions {
  /** Overrides for the TypeSafe client; `TYPESAFE_API_KEY` and `JEV_MODEL` fill the rest. */
  readonly typesafe?: Partial<Omit<TypeSafeClientOptions, 'onCall'>>;
}

/**
 * The Jev keep-layout tier as an eval plugin. Its one arm,
 * {@link KEEP_LAYOUT_ARM}, composes the tier in front of the run's fallback
 * planner with `withFallback`, the way the demo composes it, so the
 * full-planner eval can compare it with the other arms. It is not a
 * default arm, and its report rows come from the runner's shared rows.
 * The light-tier report on the `/shop` intents runs from
 * `src/eval-keep-layout/cli.ts`.
 */
export function keepLayoutPluginWith(
  options: KeepLayoutPluginOptions = {},
): PlannerEvalPlugin<JevCall> {
  const typesafe = typesafeSettings(options.typesafe);
  return {
    name: 'keep-layout',
    stageOrder: [KEEP_LAYOUT_STAGE],
    phases: { select: KEEP_LAYOUT_STAGE, layout: KEEP_LAYOUT_STAGE },
    arms: [
      {
        name: KEEP_LAYOUT_ARM,
        kind: KEEP_LAYOUT_ARM,
        requiredEnv: ['OPENAI_API_KEY', ...TYPESAFE_ENV],
        build: (deps) =>
          asReplyRequiredPlanner(
            withFallback(
              pipeline(
                named(
                  KEEP_LAYOUT_STAGE,
                  buildJevKeepLayoutPlanner({
                    ask: createTypeSafeClient({
                      ...typesafe(),
                      onCall: deps.onCall,
                    }),
                  }),
                ),
              ),
              deps.fallback,
            ),
          ),
      },
    ],
  };
}

/** The keep-layout plugin on the TypeSafe settings from the environment. */
export const keepLayoutPlugin: PlannerEvalPlugin<JevCall> =
  keepLayoutPluginWith();
