/**
 * One definition of "a playground engine", shared by both transports.
 *
 * Local and hosted differ in adapter key source, logger, model options and,
 * for now, the agent slot: only local engines register the agent and its
 * Server Tools, while the hosted Worker stays on the chart planner path.
 * Everything else — the system rules the LLM is prompted with, retry count,
 * history window — is the product's behavior and must not depend on which
 * transport a request arrived over: a layout bug reproduced locally has to
 * be the same bug that ships.
 *
 * Kept in one place because the drift is not hypothetical. An earlier spike
 * hand-rolled its own `createEngine(...)` call and reached the deployed
 * Worker with `systemRules` / `historyStore` — plausible names that the real
 * `EngineConfig` schema rejects — failing at runtime on the first chart
 * request rather than at build time.
 */
import {
  type AgentConfig,
  createEngine,
  createInMemoryStore,
  type Engine,
  type HistoryConfig,
  type HistoryEntry,
  named,
  withFallback,
  withRetry,
} from '@maelstrom-co/engine';
import {
  jevComposedPairsPlanner,
  jevKeepLayoutPlanner,
  jevPlanner,
  type TypeSafeOptions,
} from '@maelstrom-co/planner-jev';
import {
  clarifyingLlmPlanner,
  type LlmPlannerOptions,
  llmPlanner,
} from '@maelstrom-co/planner-llm';

import { isLiveRequest, validateLivePlan } from '../talking-points/live-plan';
import { latestOrderTool } from './latest-order-tool';
import { PLAYGROUND_SYSTEM_RULES } from './planner-system-rules';
import { searchProductsTool } from './search-products-tool';
import { shopKeepLayoutReply } from './shop-keep-layout-reply';

const MAX_RETRIES = 2;
const HISTORY_MAX_ENTRIES = 20;

function createPlaygroundHistory(): HistoryConfig {
  const store = createInMemoryStore();
  const retain = (entry: HistoryEntry) =>
    entry.kind !== 'turn' || !isLiveRequest(entry.input.request);
  return {
    maxEntries: HISTORY_MAX_ENTRIES,
    deriveLLMContext: (entry, defaults) => (retain(entry) ? defaults() : []),
    store: {
      ...store,
      // Live evidence/results must not outlive their bounded request. Completed
      // live IDs therefore have no history replay; the live client never retries.
      append: (sessionId, entry) =>
        retain(entry)
          ? store.append(sessionId, entry)
          : Promise.resolve({ inserted: false }),
      replace: (sessionId, entries) =>
        store.replace(sessionId, entries.filter(retain)),
    },
  };
}
const DEMO_AGENT_INSTRUCTIONS = [
  'You are the assistant for the pet shop demo. Use your tools to look up order data instead of guessing, and answer briefly.',
  'To put something on screen, call change_screen with a plain goal that itself contains the exact values, for example the order id, and put the same values in referents.',
  'Always wait for its result before your reply.',
  'Say something is on screen only when the result is applied.',
  'When the result needs clarification, ask the user its question in plain text.',
].join(' ');

export interface PlaygroundEngineOptions {
  /** Provider binding — the one genuinely per-transport choice. */
  readonly adapter: LlmPlannerOptions['adapter'];
  /**
   * Both transports MUST pass a redacting logger. The default `consoleLogger`
   * writes provider SDK errors verbatim, including OpenAI's 401 echo of the
   * key it rejected. Hosted mode retains whatever reaches stdout via the
   * Worker's `observability.logs.persist`; local mode still holds a
   * long-lived `OPENAI_API_KEY` that must not land in terminal or CI logs.
   */
  readonly logger?: Parameters<typeof createEngine>[0]['logger'];
  readonly modelOptions?: LlmPlannerOptions['modelOptions'];
  /** Agent slot. Set on local engines only, so the hosted Worker omits it. */
  readonly agent?: AgentConfig;
}

/**
 * The local demo agent: the pet shop assistant with the latest-order and
 * product-search Server Tools, served by `adapter` and capped by the Engine
 * budget defaults.
 */
export function createDemoAgentConfig(
  adapter: LlmPlannerOptions['adapter'],
): AgentConfig {
  return {
    model: adapter,
    instructions: DEMO_AGENT_INSTRUCTIONS,
    tools: [latestOrderTool, searchProductsTool],
  };
}

/**
 * Builds an engine with the playground's shared behavior. Each call gets its
 * own history store — history is per engine, and two engines sharing one
 * store would cross conversations between the keys that built them.
 */
export function createPlaygroundEngine(
  options: PlaygroundEngineOptions,
): Engine {
  return createEngine({
    planner: createPlaygroundLlmPlanner(options),
    validatePlan: validateLivePlan,
    retry: { max: MAX_RETRIES },
    history: createPlaygroundHistory(),
    ...(options.logger === undefined ? {} : { logger: options.logger }),
    ...(options.agent === undefined ? {} : { agent: options.agent }),
  });
}

/**
 * The Jev planners `MAELSTROM_PLANNER` selects: `jev` is the POC planner,
 * `jev-composed-pairs` the experimental planner that composes the layout
 * from Jev's answers about pairs of instances.
 */
export type JevPlannerName = 'jev' | 'jev-composed-pairs';

export interface JevPlaygroundEngineOptions extends PlaygroundEngineOptions {
  /** Which Jev planner plans. Defaults to `jev`. */
  readonly planner?: JevPlannerName;
  /** TypeSafe key and pinned Jev model. Local server only. */
  readonly typesafe: TypeSafeOptions;
}

/**
 * The local Jev engine (`MAELSTROM_PLANNER=jev` or `jev-composed-pairs`):
 * Jev plans, and any deferral re-plans with `llmPlanner`, because the Jev
 * `fallback` type cannot accept a clarification. The engine runs with
 * `retry: false` because the Jev pipeline validates its own candidate. Both
 * Jev planners retry the fallback once themselves.
 */
export function createJevPlaygroundEngine(
  options: JevPlaygroundEngineOptions,
): Engine {
  const modelOptions =
    options.modelOptions === undefined
      ? {}
      : { modelOptions: options.modelOptions };
  const planner =
    options.planner === 'jev-composed-pairs'
      ? jevComposedPairsPlanner
      : jevPlanner;
  return createEngine({
    planner: planner({
      typesafe: options.typesafe,
      adapter: options.adapter,
      ...modelOptions,
      fallback: llmPlanner({
        adapter: options.adapter,
        prompt: { system: { rules: { append: PLAYGROUND_SYSTEM_RULES } } },
        ...modelOptions,
      }),
    }),
    validatePlan: validateLivePlan,
    retry: false,
    history: createPlaygroundHistory(),
    ...(options.logger === undefined ? {} : { logger: options.logger }),
    ...(options.agent === undefined ? {} : { agent: options.agent }),
  });
}

/** Options of {@link createKeepLayoutPlaygroundEngine}. */
export interface KeepLayoutPlaygroundEngineOptions extends PlaygroundEngineOptions {
  /** TypeSafe key and pinned Jev model. Local server only. */
  readonly typesafe: TypeSafeOptions;
}

/**
 * The local keep-layout engine (`MAELSTROM_PLANNER=jev-keep-layout`): the
 * Jev keep-layout planner answers first and keeps the layout, and every
 * hand-off goes to the same clarifying LLM planner the default engine uses,
 * retried up to twice. The engine runs with `retry: false` because the
 * retry wraps only the LLM planner. Replies for the shop's Actions come
 * from {@link shopKeepLayoutReply}.
 */
export function createKeepLayoutPlaygroundEngine(
  options: KeepLayoutPlaygroundEngineOptions,
): Engine {
  return createEngine({
    planner: withFallback(
      named(
        'jevKeepLayout',
        jevKeepLayoutPlanner({
          typesafe: options.typesafe,
          reply: shopKeepLayoutReply,
        }),
      ),
      withRetry(createPlaygroundLlmPlanner(options), { max: MAX_RETRIES }),
    ),
    validatePlan: validateLivePlan,
    retry: false,
    history: createPlaygroundHistory(),
    ...(options.logger === undefined ? {} : { logger: options.logger }),
    ...(options.agent === undefined ? {} : { agent: options.agent }),
  });
}

function createPlaygroundLlmPlanner(options: PlaygroundEngineOptions) {
  return clarifyingLlmPlanner({
    adapter: options.adapter,
    prompt: { system: { rules: { append: PLAYGROUND_SYSTEM_RULES } } },
    ...(options.modelOptions === undefined
      ? {}
      : { modelOptions: options.modelOptions }),
  });
}
