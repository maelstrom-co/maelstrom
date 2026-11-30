import {
  type ClarifyingPlanner,
  createEngine,
  isDeferred,
  type Logger,
} from '@maelstrom-co/engine';
import { buildJevKeepLayoutPlanner } from '@maelstrom-co/planner-jev/_internal';
import type { Ask } from '@maelstrom-co/planner-jev/_internal';
import {
  ChartRequestMessage,
  isErr,
  isOk,
  MessageId,
  SessionId,
  type VesselDefinition,
} from '@maelstrom-co/protocol';

import { shopChartRequest } from './fixtures/shop-charts.js';
import type { KeepLayoutCase } from './keep-layout-case.js';
import {
  type KeepLayoutOutcome,
  type KeepLayoutScore,
  scoreKeepLayout,
} from './score.js';

/** What {@link runKeepLayoutEval} takes. */
export interface KeepLayoutRunOptions {
  /** The intents to run, in order. */
  readonly cases: readonly KeepLayoutCase[];
  /** The `/shop` Vessel definitions every Chart request declares. */
  readonly vessels: readonly VesselDefinition[];
  /** The decision client for one intent: a scripted Ask, or one live client shared by every intent. */
  askFor(testCase: KeepLayoutCase): Ask;
  /** The light tier's per-call decision timeout in milliseconds. Defaults to the planner's own. */
  readonly timeoutMs?: number;
}

/** One intent's result: what the light tier did, its verdict, and how long it took. */
export interface KeepLayoutRow {
  /** The intent. */
  readonly testCase: KeepLayoutCase;
  /** What the light tier did. */
  readonly outcome: KeepLayoutOutcome;
  /** The verdict against the intent's expectation. */
  readonly score: KeepLayoutScore;
  /** Wall time of the light tier's planner stage, decision calls and validation included. */
  readonly turnMs: number;
  /** The summed wall time of the decision calls, absent when the tier made none. */
  readonly decisionMs?: number;
  /** How many decision calls the tier made. */
  readonly decisions: number;
}

/**
 * Runs every intent through the Jev keep-layout planner inside a real
 * Engine with retry off and no fallback, one fresh Engine per intent, and
 * scores each outcome. A light answer is read from the Engine's shipped
 * response, a hand-off from the planner's structured deferral code, so
 * nothing depends on the deferral's reason text.
 */
export async function runKeepLayoutEval(
  options: KeepLayoutRunOptions,
): Promise<readonly KeepLayoutRow[]> {
  const rows: KeepLayoutRow[] = [];
  for (const [index, testCase] of options.cases.entries())
    rows.push(await runCase(options, testCase, index));
  return rows;
}

const silent: Logger = { debug() {}, info() {}, warn() {}, error() {} };

async function runCase(
  options: KeepLayoutRunOptions,
  testCase: KeepLayoutCase,
  index: number,
): Promise<KeepLayoutRow> {
  const calls: number[] = [];
  const ask = options.askFor(testCase);
  const timedAsk: Ask = async (stage, evaluation, ctx) => {
    const started = performance.now();
    try {
      return await ask(stage, evaluation, ctx);
    } finally {
      calls.push(performance.now() - started);
    }
  };
  const lightTier = buildJevKeepLayoutPlanner(
    { ask: timedAsk },
    options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs },
  );
  let planned: Awaited<ReturnType<ClarifyingPlanner>> | undefined;
  let turnMs = 0;
  const planner: ClarifyingPlanner = async (input, ctx) => {
    const started = performance.now();
    try {
      planned = await lightTier(input, ctx);
      return planned;
    } finally {
      turnMs = performance.now() - started;
    }
  };
  const outcome = await handle(
    createEngine({ planner, retry: false, logger: silent }),
    testCase,
    index,
    options.vessels,
    () => planned,
  );
  return {
    testCase,
    outcome,
    score: scoreKeepLayout(testCase.expect, outcome),
    turnMs: Math.round(turnMs),
    ...(calls.length > 0 && {
      decisionMs: Math.round(calls.reduce((sum, ms) => sum + ms, 0)),
    }),
    decisions: calls.length,
  };
}

async function handle(
  engine: ReturnType<typeof createEngine>,
  testCase: KeepLayoutCase,
  index: number,
  vessels: readonly VesselDefinition[],
  planned: () => Awaited<ReturnType<ClarifyingPlanner>> | undefined,
): Promise<KeepLayoutOutcome> {
  try {
    const result = await engine.handle(
      ChartRequestMessage({
        sessionId: SessionId('keep-layout-eval'),
        id: MessageId(`keep-layout-${index}-${testCase.id}`),
        request: shopChartRequest(testCase, vessels),
      }),
    );
    const stage = planned();
    if (stage && isErr(stage) && isDeferred(stage.error))
      return {
        kind: 'handoff',
        code: stage.error.code ?? stage.error.reason,
        ...(stage.error.detail && { detail: stage.error.detail }),
      };
    if (isOk(result) && result.value.type === 'chart_response')
      return {
        kind: 'light',
        picks: result.value.response.executionPlan.map((execution) => ({
          instanceId: execution.instanceId,
          action: execution.action,
          params: execution.params ?? {},
        })),
      };
    return {
      kind: 'error',
      message: isErr(result)
        ? `${result.error._tag}: ${result.error.message}`
        : `unexpected ${result.value.type}`,
    };
  } catch (error) {
    return {
      kind: 'error',
      message: error instanceof Error ? error.message : String(error),
    };
  }
}
