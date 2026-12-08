import type { KeepLayoutDeferralCode } from '@maelstrom-co/planner-jev';

import { percentile } from '../../core/stats.js';
import type {
  KeepLayoutEffectClass,
  KeepLayoutExpectation,
} from './keep-layout-case.js';
import type { KeepLayoutRow } from './run.js';
import {
  KEEP_LAYOUT_VERDICTS,
  type KeepLayoutOutcome,
  type KeepLayoutScore,
  type WrongLightReason,
} from './score.js';

/**
 * The composed Planner prototype's light-tier result on the same 30
 * intents, printed beside every report as a reference, not a pass line:
 * the prototype was tuned on these intents and handed off every side
 * effect, which the light tier now answers.
 */
export const PROTOTYPE_REFERENCE = {
  lightCorrect: 13,
  lightAnswered: 13,
  handoffs: 17,
  total: 30,
  p50Ms: 248,
} as const;

/** Median and maximum of one latency, over `count` samples. */
export interface LatencySummary {
  /** Nearest-rank median in milliseconds, absent without samples. */
  readonly p50?: number;
  /** Maximum in milliseconds, absent without samples. */
  readonly max?: number;
  /** How many samples the figures cover. */
  readonly count: number;
}

/** Verdict counts for the intents of one effect class. */
export interface EffectClassSummary {
  /** Intents in the class. */
  readonly total: number;
  /** Count per verdict. */
  readonly verdicts: Readonly<Record<KeepLayoutScore['verdict'], number>>;
}

/** How often the light tier handed off with one code, and how many of those hand-offs were expected. */
export interface HandoffCodeCount {
  /** The deferral code. */
  readonly code: string;
  /** Hand-offs with this code. */
  readonly observed: number;
  /** Of those, the hand-offs whose intent expected this code. */
  readonly expected: number;
}

/** The aggregate figures of one light-tier run. */
export interface KeepLayoutSummary {
  /** Intents run. */
  readonly total: number;
  /** Count per verdict. */
  readonly verdicts: Readonly<Record<KeepLayoutScore['verdict'], number>>;
  /** Wrong light answers per reason. */
  readonly wrong: Readonly<Record<WrongLightReason, number>>;
  /** Intents that expect a light answer. */
  readonly expectedLight: number;
  /** Intents the light tier answered. */
  readonly answered: number;
  /** Intents the light tier handed off. */
  readonly handoffs: number;
  /** Hand-offs per code, most frequent first. */
  readonly handoffCodes: readonly HandoffCodeCount[];
  /** Verdicts split by effect class. */
  readonly byEffect: Readonly<
    Record<KeepLayoutEffectClass, EffectClassSummary>
  >;
  /** Summed decision call time per intent, over every intent with a decision call. */
  readonly decisionLatency: LatencySummary;
  /** Planner stage time per answered intent, decision calls and validation included. */
  readonly lightTierLatency: LatencySummary;
}

/** Aggregates the rows of one run. */
export function summarizeKeepLayout(
  rows: readonly KeepLayoutRow[],
): KeepLayoutSummary {
  const codes = new Map<string, HandoffCodeCount>();
  for (const row of rows) {
    if (row.outcome.kind !== 'handoff') continue;
    const code = row.outcome.code;
    const count = codes.get(code) ?? { code, observed: 0, expected: 0 };
    codes.set(code, {
      code,
      observed: count.observed + 1,
      expected:
        count.expected + (expectsCode(row.testCase.expect, code) ? 1 : 0),
    });
  }
  const answered = rows.filter((row) => row.outcome.kind === 'light');
  return {
    total: rows.length,
    verdicts: verdictCounts(rows),
    wrong: wrongCounts(rows),
    expectedLight: rows.filter((row) => row.testCase.expect.outcome === 'light')
      .length,
    answered: answered.length,
    handoffs: codes.size === 0 ? 0 : sum([...codes.values()], 'observed'),
    handoffCodes: [...codes.values()].sort(
      (left, right) =>
        right.observed - left.observed || left.code.localeCompare(right.code),
    ),
    byEffect: {
      view: effectSummary(rows, 'view'),
      side_effect: effectSummary(rows, 'side_effect'),
    },
    decisionLatency: latency(
      rows.flatMap((row) =>
        row.decisionMs === undefined ? [] : [row.decisionMs],
      ),
    ),
    lightTierLatency: latency(answered.map((row) => row.turnMs)),
  };
}

/**
 * The printable report: one block per intent (verdict, latency, chart,
 * intent, expected and observed outcome), then the summary and the
 * {@link PROTOTYPE_REFERENCE}. `mode` names the decision client, scripted
 * ideal answers or the live Jev model, and is printed in the header.
 */
export function formatKeepLayoutReport(
  rows: readonly KeepLayoutRow[],
  mode: string,
): string {
  const summary = summarizeKeepLayout(rows);
  const lines = [`Light-tier eval: ${rows.length} intents, ${mode}.`];
  for (const [index, row] of rows.entries())
    lines.push(
      `${String(index + 1).padStart(2)} ${verdictLabel(row.score).padEnd(34)} ${milliseconds(row.decisionMs).padStart(6)} ${row.testCase.chart.padEnd(6)} ${row.testCase.effect === 'side_effect' ? 'side effect' : 'view       '} ${row.testCase.id}: "${row.testCase.intent}"`,
      `     expected ${describeExpectation(row.testCase.expect)}`,
      `     got      ${describeOutcome(row.outcome)}`,
    );
  const { verdicts, wrong } = summary;
  lines.push(
    '',
    `Summary (${summary.total} intents, ${mode})`,
    `  light correct         ${verdicts.correct_light}/${summary.expectedLight} light-expected intents, ${verdicts.correct_light}/${summary.answered} light answers`,
    `  light wrong           ${verdicts.wrong_light} (${formatCounts(wrong)})`,
    `  missed light          ${verdicts.missed_light} (handed off although a light answer was expected)`,
    `  hand-offs             ${summary.handoffs}/${summary.total}, expected ${summary.total - summary.expectedLight}/${summary.total}`,
    `  correct hand-offs     ${verdicts.correct_handoff}`,
    `  mismatched hand-offs  ${verdicts.mismatched_handoff} (handed off as expected, with an unexpected code)`,
    `  hand-off codes        ${summary.handoffCodes.map((count) => `${count.code}=${count.observed} (${count.expected} expected)`).join(', ') || 'none'}`,
    `  errors                ${verdicts.error}`,
    ...(['view', 'side_effect'] as const).map(
      (effect) =>
        `  ${(effect === 'view' ? 'view intents' : 'side-effect intents').padEnd(21)} ${describeEffect(summary.byEffect[effect])}`,
    ),
    `  decision latency      ${describeLatency(summary.decisionLatency)} (summed decision calls per intent)`,
    `  light-tier latency    ${describeLatency(summary.lightTierLatency)} (answered intents, decisions and validation)`,
    '',
    `Prototype reference: ${PROTOTYPE_REFERENCE.lightCorrect} of ${PROTOTYPE_REFERENCE.lightAnswered} light answers correct, ${PROTOTYPE_REFERENCE.handoffs} of ${PROTOTYPE_REFERENCE.total} hand-offs, about ${PROTOTYPE_REFERENCE.p50Ms} ms p50.`,
    '  Tuned on the same intents with different expectations: the prototype handed off every side effect.',
  );
  return lines.join('\n');
}

function expectsCode(
  expect: KeepLayoutExpectation,
  code: KeepLayoutDeferralCode,
): boolean {
  return (
    expect.outcome === 'handoff' &&
    (expect.codes === 'any' || expect.codes.includes(code))
  );
}

function verdictCounts(
  rows: readonly KeepLayoutRow[],
): Record<KeepLayoutScore['verdict'], number> {
  return Object.fromEntries(
    KEEP_LAYOUT_VERDICTS.map((verdict) => [
      verdict,
      rows.filter((row) => row.score.verdict === verdict).length,
    ]),
  ) as Record<KeepLayoutScore['verdict'], number>;
}

function wrongCounts(
  rows: readonly KeepLayoutRow[],
): Record<WrongLightReason, number> {
  const counts: Record<WrongLightReason, number> = {
    wrong_action: 0,
    wrong_parameters: 0,
    wrong_instance: 0,
    wrong_step_count: 0,
    should_hand_off: 0,
  };
  for (const row of rows)
    if (row.score.verdict === 'wrong_light') counts[row.score.wrong] += 1;
  return counts;
}

function effectSummary(
  rows: readonly KeepLayoutRow[],
  effect: KeepLayoutEffectClass,
): EffectClassSummary {
  const inClass = rows.filter((row) => row.testCase.effect === effect);
  return { total: inClass.length, verdicts: verdictCounts(inClass) };
}

function latency(values: readonly number[]): LatencySummary {
  const p50 = percentile(values, 50);
  return {
    ...(p50 !== undefined && { p50, max: Math.max(...values) }),
    count: values.length,
  };
}

function sum<T>(items: readonly T[], key: keyof T): number {
  return items.reduce((total, item) => total + Number(item[key]), 0);
}

function verdictLabel(score: KeepLayoutScore): string {
  return score.verdict === 'wrong_light'
    ? `wrong_light (${score.wrong})`
    : score.verdict;
}

function milliseconds(ms: number | undefined): string {
  return ms === undefined ? '-' : `${ms}ms`;
}

function describeExpectation(expect: KeepLayoutExpectation): string {
  if (expect.outcome === 'light')
    return `LIGHT ${expect.sequences
      .map((sequence) =>
        sequence
          .map(
            (pick) =>
              `${pick.instanceId}.${pick.action} ${JSON.stringify(pick.params ?? {})}`,
          )
          .join(' then '),
      )
      .join(' | ')}`;
  return `HANDOFF ${expect.codes === 'any' ? 'any code' : expect.codes.join(' | ')}`;
}

function describeOutcome(outcome: KeepLayoutOutcome): string {
  switch (outcome.kind) {
    case 'light':
      return `LIGHT ${outcome.picks
        .map(
          (pick) =>
            `${pick.instanceId}.${pick.action} ${JSON.stringify(pick.params)}`,
        )
        .join(' then ')}`;
    case 'handoff':
      return `HANDOFF ${outcome.code}${outcome.detail ? ` ${JSON.stringify(outcome.detail)}` : ''}`;
    case 'error':
      return `ERROR ${outcome.message}`;
  }
}

function describeEffect(summary: EffectClassSummary): string {
  return `${summary.total} intents: ${formatCounts(summary.verdicts)}`;
}

function formatCounts(counts: Readonly<Record<string, number>>): string {
  return (
    Object.entries(counts)
      .filter(([, count]) => count > 0)
      .map(([name, count]) => `${name}=${count}`)
      .join(', ') || 'none'
  );
}

function describeLatency(summary: LatencySummary): string {
  return summary.p50 === undefined
    ? 'no samples'
    : `p50 ${summary.p50}ms, max ${summary.max}ms over ${summary.count}`;
}
