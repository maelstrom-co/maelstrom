import type { KeepLayoutDeferralCode } from '@maelstrom-co/planner-jev';

import type {
  ExpectedPick,
  KeepLayoutExpectation,
} from './keep-layout-case.js';

/** One Action the light tier shipped, read from its execution plan. */
export interface ObservedPick {
  /** The Instance the Action runs on. */
  readonly instanceId: string;
  /** The Action name. */
  readonly action: string;
  /** The parameters it carries, `{}` when it has none. */
  readonly params: Readonly<Record<string, unknown>>;
}

/**
 * What the light tier did with one intent: shipped Actions on the current
 * layout (`light`), handed off with a deferral code (`handoff`), or failed
 * in a way that is neither (`error`).
 */
export type KeepLayoutOutcome =
  | { readonly kind: 'light'; readonly picks: readonly ObservedPick[] }
  | {
      readonly kind: 'handoff';
      readonly code: KeepLayoutDeferralCode;
      readonly detail?: Readonly<Record<string, unknown>>;
    }
  | { readonly kind: 'error'; readonly message: string };

/** Why a light answer is wrong. `should_hand_off` means a hand-off was expected. */
export type WrongLightReason =
  | 'wrong_instance'
  | 'wrong_action'
  | 'wrong_parameters'
  | 'wrong_step_count'
  | 'should_hand_off';

/**
 * The verdict on one intent:
 * - `correct_light`: shipped one of the expected sequences
 * - `wrong_light`: shipped Actions, but not an expected sequence, or a hand-off was expected
 * - `missed_light`: handed off although a light answer was expected
 * - `correct_handoff`: handed off with an expected code
 * - `mismatched_handoff`: handed off as expected, with an unexpected code
 * - `error`: the run failed without an outcome
 */
export type KeepLayoutScore =
  | { readonly verdict: 'correct_light' }
  | { readonly verdict: 'wrong_light'; readonly wrong: WrongLightReason }
  | { readonly verdict: 'missed_light' }
  | { readonly verdict: 'correct_handoff' }
  | { readonly verdict: 'mismatched_handoff' }
  | { readonly verdict: 'error' };

/** Every verdict, in report order. */
export const KEEP_LAYOUT_VERDICTS = [
  'correct_light',
  'wrong_light',
  'missed_light',
  'correct_handoff',
  'mismatched_handoff',
  'error',
] as const satisfies readonly KeepLayoutScore['verdict'][];

/**
 * Scores one outcome against its expectation. A wrong light answer names
 * the closest expected sequence's first difference: step count, then
 * Action, then Instance, then parameters.
 */
export function scoreKeepLayout(
  expectation: KeepLayoutExpectation,
  outcome: KeepLayoutOutcome,
): KeepLayoutScore {
  if (outcome.kind === 'error') return { verdict: 'error' };
  if (expectation.outcome === 'handoff') {
    if (outcome.kind === 'light')
      return { verdict: 'wrong_light', wrong: 'should_hand_off' };
    return expectation.codes === 'any' ||
      expectation.codes.includes(outcome.code)
      ? { verdict: 'correct_handoff' }
      : { verdict: 'mismatched_handoff' };
  }
  if (outcome.kind === 'handoff') return { verdict: 'missed_light' };
  const differences = expectation.sequences.map((sequence) =>
    firstDifference(sequence, outcome.picks),
  );
  if (differences.includes(undefined)) return { verdict: 'correct_light' };
  const wrong = [...WRONG_ORDER]
    .reverse()
    .find((reason) => differences.includes(reason));
  return { verdict: 'wrong_light', wrong: wrong ?? 'wrong_action' };
}

const WRONG_ORDER: readonly WrongLightReason[] = [
  'wrong_step_count',
  'wrong_action',
  'wrong_instance',
  'wrong_parameters',
];

function firstDifference(
  expected: readonly ExpectedPick[],
  observed: readonly ObservedPick[],
): WrongLightReason | undefined {
  if (expected.length !== observed.length) return 'wrong_step_count';
  for (const [index, pick] of expected.entries()) {
    const got = observed[index];
    if (!got) return 'wrong_step_count';
    if (got.action !== pick.action) return 'wrong_action';
    if (got.instanceId !== pick.instanceId) return 'wrong_instance';
    if (!paramsMatch(pick, got.params)) return 'wrong_parameters';
  }
  return undefined;
}

function paramsMatch(
  pick: ExpectedPick,
  params: Readonly<Record<string, unknown>>,
): boolean {
  const expected = pick.params ?? {};
  for (const [name, value] of Object.entries(params)) {
    if (Object.hasOwn(expected, name)) {
      if (!sameValue(expected[name], value)) return false;
    } else if (
      !pick.allowExtra?.[name]?.some((allowed) => sameValue(allowed, value))
    )
      return false;
  }
  return Object.keys(expected).every((name) => Object.hasOwn(params, name));
}

function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}
