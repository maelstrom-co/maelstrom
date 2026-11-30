import type { KeepLayoutDeferralCode } from '@maelstrom-co/planner-jev';

/** The starting screens the light-tier intents run against, defined in `fixtures/shop-charts.ts`. */
export type ShopChartName = 'full' | 'browse' | 'deep' | 'narrow';

/**
 * Whether an intent only changes what the shop shows (`view`) or changes
 * shop state, such as the cart or an order (`side_effect`). Set by hand
 * from what the intent does, not from the Action's declared `effect`: for
 * example `clearCart` is declared idempotent yet empties the cart.
 */
export type KeepLayoutEffectClass = 'view' | 'side_effect';

/** One Action the light tier should ship, on one Instance. */
export interface ExpectedPick {
  /** The Instance the Action runs on, for example `catalog-main`. */
  readonly instanceId: string;
  /** The Action name. */
  readonly action: string;
  /** Every parameter the Action must carry, with its exact value. */
  readonly params?: Readonly<Record<string, unknown>>;
  /** Optional parameters that may also appear, with the values that still count as correct. */
  readonly allowExtra?: Readonly<Record<string, readonly unknown[]>>;
}

/**
 * What the light tier should do with one intent: ship one of the listed
 * Action sequences (`light`), or hand off with one of the listed codes
 * (`handoff`, where `any` accepts every code).
 */
export type KeepLayoutExpectation =
  | {
      readonly outcome: 'light';
      readonly sequences: readonly (readonly ExpectedPick[])[];
    }
  | {
      readonly outcome: 'handoff';
      readonly codes: readonly KeepLayoutDeferralCode[] | 'any';
    };

/** A parameter answer that is not a value: the intent gives it indirectly, or not at all. */
export type IdealParameterAnswer = {
  readonly answer: 'stated_elsewhere' | 'not_stated';
};

/** One step of what an ideal decision model answers: the Action it picks and each parameter's value. */
export interface IdealStep {
  /** The Instance whose Action is picked. */
  readonly instanceId: string;
  /** The Action name. */
  readonly action: string;
  /** Parameter values, or {@link IdealParameterAnswer} for a value the intent does not give as an option. Unlisted optional parameters are omitted. */
  readonly params?: Readonly<Record<string, unknown>>;
}

/**
 * How an ideal decision model answers the light tier's questions for one
 * intent, which the scripted mode replays:
 * - `screen_change`: the intent asks to change the screen itself
 * - `choice`: the action question's `not_on_screen`, `not_offered` or `several_fit`
 * - `steps`: the Actions to pick in order, one per decision call
 */
export type IdealAnswer =
  | { readonly kind: 'screen_change' }
  | {
      readonly kind: 'choice';
      readonly choice: 'not_on_screen' | 'not_offered' | 'several_fit';
    }
  | { readonly kind: 'steps'; readonly steps: readonly IdealStep[] };

/** One light-tier eval intent: its starting screen, the intent and its referents, and what should happen. */
export interface KeepLayoutCase {
  /** Stable identifier, used by `--case`. */
  readonly id: string;
  /** The starting screen. */
  readonly chart: ShopChartName;
  /** The user intent text. */
  readonly intent: string;
  /** Typed facts the intent refers to, keyed by parameter name, as the agent loop sends them. */
  readonly referents?: Readonly<Record<string, unknown>>;
  /** Whether the intent changes shop state, for the split report. */
  readonly effect: KeepLayoutEffectClass;
  /** The correct outcome. */
  readonly expect: KeepLayoutExpectation;
  /** What the scripted mode answers. Defaults to the first expected sequence of a `light` expectation, so a `handoff` case must set it. */
  readonly ideal?: IdealAnswer;
}
