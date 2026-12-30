import {
  cancellationError,
  type CancellationError,
  type Deferred,
  deferred,
  isDeferred,
  legalActions,
  type PlannerCandidate,
  type PlannerOutput,
  type PlanningInput,
  type ReplylessCandidate,
  type Stage,
  type StageContext,
} from '@maelstrom-co/engine';
import {
  type ActionParameter,
  type ChartRequest,
  err,
  getVisibleInstanceIds,
  type InstanceId,
  isErr,
  type JsonValue,
  ok,
  type Result,
  type TilingLayout,
  type UserIntentReason,
  type VariantName,
  type VesselAction,
  type VesselId,
  type VesselInstanceSnapshot,
} from '@maelstrom-co/protocol';

import type { Ask } from '../ask.js';
import { KEEP_LAYOUT_SOURCE } from '../defer.js';
import type { TypeSafeOptions } from '../jev-planner.js';
import { layoutFits } from '../layout-fit.js';
import {
  bindParameterChoices,
  enumSnapshotOf,
  type ParameterSlot,
  parameterQuestions,
} from '../parameter-questions.js';
import { enumValues } from '../parameters.js';
import {
  type Answer,
  choice,
  noul,
  type Question,
  recentHistory,
  type Reply,
} from '../questions.js';
import { createTypeSafeClient } from '../typesafe-client.js';

/**
 * Every code a keep-layout deferral carries, so apps and evals can count
 * hand-offs by reason.
 */
export const KEEP_LAYOUT_DEFERRAL_CODES = [
  'not_single_user_intent',
  'no_visible_actions',
  'screen_must_change',
  'target_not_visible',
  'action_not_offered_at_variant',
  'ambiguous_target',
  'parameter_missing',
  'parameter_needs_generated_text',
  'sequence_too_long',
  'layout_no_longer_fits',
  'decision_timeout',
  'decision_error',
  'validation_rejected',
] as const;

/** Why the keep-layout planner handed a request on: the `code` of its deferral. */
export type KeepLayoutDeferralCode =
  (typeof KEEP_LAYOUT_DEFERRAL_CODES)[number];

/** One Action the keep-layout planner is about to ship. */
export interface KeepLayoutPick {
  /** The visible Instance the Action runs on. */
  readonly instanceId: InstanceId;
  /** The Vessel of that Instance. */
  readonly vesselId: VesselId;
  /** The Action's name, offered at the Instance's Variant when it runs. */
  readonly action: VesselAction['name'];
  /** The bound parameter values, keyed by parameter name. */
  readonly parameters: Readonly<Record<string, unknown>>;
}

/** What a {@link JevKeepLayoutOptions.reply} hook receives. */
export interface KeepLayoutPicks {
  /** The Actions to ship, in execution order. */
  readonly picks: readonly KeepLayoutPick[];
  /** The request being planned. */
  readonly request: ChartRequest;
}

/** Options of {@link buildJevKeepLayoutPlanner} that do not depend on the provider. */
export interface JevKeepLayoutOptions {
  /**
   * Hand off with `decision_timeout` when Jev has not answered one call by
   * then, in milliseconds. A positive integer no larger than 2147483647.
   * Defaults to 800. In {@link jevKeepLayoutPlanner} it wins over
   * `typesafe.timeoutMs`, and the resolved value is both this per-call
   * deadline and the TypeSafe client's per-call timeout.
   */
  readonly timeoutMs?: number;
  /**
   * Writes the `userMessage` for the picks when the request wants a reply.
   * Defaults to `Done.`. Never called under `skipReply: true`.
   */
  readonly reply?: (picks: KeepLayoutPicks) => string;
}

/** Options of {@link jevKeepLayoutPlanner}. */
export interface JevKeepLayoutPlannerOptions extends JevKeepLayoutOptions {
  /**
   * TypeSafe Jev credentials and transport settings. Its `timeoutMs` applies
   * only when {@link JevKeepLayoutOptions.timeoutMs} is unset, and it then
   * replaces the 800 ms default for both the deadline and the client. Its
   * `logReplies` logs each raw Jev reply at debug as `jev.reply`. This
   * planner logs no `jev.request` or `jev.result`: each turn is logged at
   * info as `jev.keep_layout`.
   */
  readonly typesafe: TypeSafeOptions;
}

/** What {@link buildJevKeepLayoutPlanner} needs from a provider. */
export interface JevKeepLayoutDeps {
  /** Asks the decision provider one evaluation. */
  readonly ask: Ask;
}

/** Default {@link JevKeepLayoutOptions.timeoutMs}. */
export const KEEP_LAYOUT_TIMEOUT_MS = 800;

const DEFAULT_REPLY = 'Done.';
const MAX_TIMER_MS = 2_147_483_647;
const MIN_ACTION_CONFIDENCE = 0.5;
const YES_THRESHOLD = 0.5;
const SCREEN_QUESTION = 'screen';
const ACTION_QUESTION = 'action';
const MORE_STEPS_QUESTION = 'more_steps';
const NOT_ON_SCREEN = 'not_on_screen';
const NOT_OFFERED = 'not_offered';
const SEVERAL_FIT = 'several_fit';
const DONE = 'done';
const MAX_EXTRA_CALLS = 3;

/**
 * A light Planner that keeps the current tiling layout and plans Actions on
 * visible Instances with TypeSafe Jev. One combined call answers whether the
 * screen must change, which offered Action carries out the intent, its
 * parameter values and whether more steps follow. When they do, it plans one
 * step per call from the Variants the earlier steps lead to, with at most 3
 * extra calls before it defers `sequence_too_long`. Parameters named in the
 * intent's `referents` bind to the referent value.
 *
 * It never changes the layout, never asks the user and never wraps a
 * fallback: anything it cannot plan defers with `source: 'jevKeepLayout'`
 * and a {@link KeepLayoutDeferralCode}, so compose it with `withFallback`.
 * It may pick any offered Action, side effects included. The Engine still
 * validates the candidate, and a validation error, a recommended retry, a
 * skipped Action or a dropped layout entry defers instead of shipping a
 * healed plan.
 *
 * @throws {Error} If an option is invalid. The message never contains the key.
 *
 * @example
 * ```ts
 * const planner = withFallback(
 *   jevKeepLayoutPlanner({
 *     typesafe: { apiKey: env.TYPESAFE_API_KEY, model: env.JEV_MODEL },
 *   }),
 *   withRetry(llmPlanner({ adapter }), { max: 2 }),
 * );
 * const engine = createEngine({ planner, retry: false });
 * ```
 */
export function jevKeepLayoutPlanner(
  options: JevKeepLayoutPlannerOptions,
): Stage<PlanningInput, PlannerOutput> {
  const timeoutMs = validTimeout(
    options.timeoutMs ?? options.typesafe.timeoutMs ?? KEEP_LAYOUT_TIMEOUT_MS,
  );
  return buildJevKeepLayoutPlanner(
    { ask: createTypeSafeClient({ ...options.typesafe, timeoutMs }) },
    { ...options, timeoutMs },
  );
}

/**
 * {@link jevKeepLayoutPlanner} over any provider's `ask`, for evals and
 * alternative decision providers. The request's signal reaches `ask`
 * unchanged. The `timeoutMs` deadline only stops waiting for the answer, so
 * a custom `ask` owns aborting its own transport.
 *
 * @throws {Error} If `timeoutMs` is not a positive integer no larger than
 * 2147483647.
 */
export function buildJevKeepLayoutPlanner(
  deps: JevKeepLayoutDeps,
  options: JevKeepLayoutOptions = {},
): Stage<PlanningInput, PlannerOutput> {
  const timeoutMs = validTimeout(options.timeoutMs ?? KEEP_LAYOUT_TIMEOUT_MS);
  return async (input, ctx) => {
    const turn = new TurnRecord(input, ctx);
    const outcome = await planKeepingLayout(
      input,
      ctx,
      deps.ask,
      timeoutMs,
      options.reply,
      turn,
    );
    turn.finish(outcome);
    return outcome;
  };
}

type Outcome = Result<PlannerOutput, Deferred | CancellationError>;

interface ActionOption {
  readonly key: string;
  readonly instance: DeclaredInstance;
  readonly definition: VesselAction;
  readonly slots: readonly ParameterSlot[];
  readonly questions: Readonly<Record<string, Question>>;
  readonly referentValues: Readonly<Record<string, unknown>>;
  readonly snapshotReferents: readonly string[];
}

async function planKeepingLayout(
  input: PlanningInput,
  ctx: StageContext,
  ask: Ask,
  timeoutMs: number,
  reply: JevKeepLayoutOptions['reply'],
  turn: TurnRecord,
): Promise<Outcome> {
  if (ctx.signal?.aborted) return cancelled(ctx.signal);
  const { request } = input;
  const reasons = request.context.updateReasons;
  const reason = reasons[0];
  if (reasons.length !== 1 || reason?.type !== 'user_intent')
    return keepLayoutDeferral('not_single_user_intent');
  if (
    request.context.layoutMode !== 'tiling' ||
    request.layout.type !== 'tiling'
  )
    return keepLayoutDeferral('layout_no_longer_fits', {
      reason: 'not_tiling',
    });
  const layout = request.layout;
  const scene: Scene = {
    input,
    ctx,
    ask,
    timeoutMs,
    turn,
    reason,
    layout,
    visible: getVisibleInstanceIds(layout),
  };
  const variants = new Map(
    request.instances.map((instance) => [
      instance.instanceId,
      instance.variant,
    ]),
  );

  const picks: KeepLayoutPick[] = [];
  let lastChanged: InstanceId | undefined;
  const reached: { instanceId: InstanceId; variant: VariantName }[] = [];
  let afterStateChange = false;
  const boundReferents = new Set<string>();
  for (let extraCalls = 0; ; extraCalls += 1) {
    const step = await planStep(
      scene,
      variants,
      picks,
      afterStateChange,
      boundReferents,
    );
    if (isErr(step)) return step;
    const { pick, transitionsTo, changesState, referents, moreSteps } =
      step.value;
    if (!pick) break;
    picks.push(pick);
    turn.picks = [...picks];
    afterStateChange ||= changesState === true;
    for (const name of referents ?? []) boundReferents.add(name);
    if (transitionsTo) {
      variants.set(pick.instanceId, transitionsTo);
      lastChanged = pick.instanceId;
      reached.push({ instanceId: pick.instanceId, variant: transitionsTo });
    }
    if (!moreSteps) break;
    if (extraCalls === MAX_EXTRA_CALLS)
      return keepLayoutDeferral('sequence_too_long', { extraCalls });
  }

  const visibleAfter = declaredInstances(request, layout)
    .filter((instance) => scene.visible.has(instance.instanceId))
    .map((instance) => ({
      ...instance,
      variant: variants.get(instance.instanceId) ?? instance.variant,
    }));
  if (!layoutFits(request, layout.tree, visibleAfter)) {
    const instanceId = lastChanged ?? picks[picks.length - 1]?.instanceId;
    return keepLayoutDeferral(
      'layout_no_longer_fits',
      instanceId === undefined
        ? undefined
        : { instanceId, variant: variants.get(instanceId) ?? null },
    );
  }
  // A later transition that fails or is skipped leaves the Instance in a
  // Variant an earlier step reached, so each of those must fit its cell too.
  const unfit = reached.find(
    ({ instanceId, variant }) =>
      !layoutFits(
        request,
        layout.tree,
        visibleAfter.map((instance) =>
          instance.instanceId === instanceId
            ? { ...instance, variant }
            : instance,
        ),
      ),
  );
  if (unfit) return keepLayoutDeferral('layout_no_longer_fits', unfit);

  return validated(
    request,
    ctx,
    layout,
    picks,
    request.skipReply === true
      ? undefined
      : (reply?.({ picks, request }) ?? DEFAULT_REPLY),
  );
}

interface Scene {
  readonly input: PlanningInput;
  readonly ctx: StageContext;
  readonly ask: Ask;
  readonly timeoutMs: number;
  readonly turn: TurnRecord;
  readonly reason: UserIntentReason;
  readonly layout: TilingLayout;
  readonly visible: ReadonlySet<InstanceId>;
}

interface StepOutcome {
  readonly pick?: KeepLayoutPick;
  readonly transitionsTo?: VariantName;
  readonly changesState?: boolean;
  readonly referents?: readonly string[];
  readonly moreSteps: boolean;
}

async function planStep(
  scene: Scene,
  variants: ReadonlyMap<InstanceId, VariantName>,
  planned: readonly KeepLayoutPick[],
  afterStateChange: boolean,
  boundReferents: ReadonlySet<string>,
): Promise<Result<StepOutcome, Deferred | CancellationError>> {
  const { input, reason, layout, visible } = scene;
  const { request } = input;
  const continuing = planned.length > 0;
  const options = actionOptions(scene, variants, boundReferents);
  if (!continuing && options.length === 0)
    return keepLayoutDeferral('no_visible_actions');
  const questions: Record<string, Question> = {
    ...(!continuing && { [SCREEN_QUESTION]: SCREEN }),
    [ACTION_QUESTION]: actionQuestion(options, continuing),
    [MORE_STEPS_QUESTION]: continuing ? STILL_MORE_STEPS : MORE_STEPS,
    ...Object.assign({}, ...options.map((option) => option.questions)),
  };
  const asked = await askWithTimeout(
    scene.ask,
    {
      state: {
        intent: reason.intent,
        ...(reason.referents && { referents: reason.referents }),
        history: recentHistory(input.history),
        screen: declaredInstances(request, layout).map((instance) => ({
          instanceId: instance.instanceId,
          vesselId: instance.vesselId,
          variant: variants.get(instance.instanceId) ?? instance.variant,
          visible: visible.has(instance.instanceId),
        })),
        ...(continuing && {
          plannedActions: planned.map((pick) => ({
            instanceId: pick.instanceId,
            action: pick.action,
            parameters: pick.parameters as JsonValue,
          })),
        }),
      },
      questions,
    },
    scene.ctx,
    scene.timeoutMs,
    scene.turn,
  );
  if (isErr(asked)) return asked;
  const answers = asked.value.answers;

  if (!continuing) {
    const screen = answers[SCREEN_QUESTION];
    if (!screen)
      return keepLayoutDeferral('decision_error', { missing: SCREEN_QUESTION });
    if (isYes(screen)) return keepLayoutDeferral('screen_must_change');
  }
  const picked = answers[ACTION_QUESTION];
  if (!picked)
    return keepLayoutDeferral('decision_error', { missing: ACTION_QUESTION });
  if (continuing && picked.choice === DONE)
    return picked.confidence < MIN_ACTION_CONFIDENCE
      ? keepLayoutDeferral('ambiguous_target', {
          confidence: picked.confidence,
        })
      : ok({ moreSteps: false });
  if (picked.choice === NOT_ON_SCREEN)
    return keepLayoutDeferral('target_not_visible');
  if (picked.choice === NOT_OFFERED)
    return keepLayoutDeferral('action_not_offered_at_variant');
  if (picked.choice === SEVERAL_FIT)
    return keepLayoutDeferral('ambiguous_target');
  const option = options.find((candidate) => candidate.key === picked.choice);
  if (!option)
    return keepLayoutDeferral('decision_error', { choice: picked.choice });
  if (picked.confidence < MIN_ACTION_CONFIDENCE)
    return keepLayoutDeferral('ambiguous_target', {
      confidence: picked.confidence,
    });
  const moreSteps = answers[MORE_STEPS_QUESTION];
  if (!moreSteps)
    return keepLayoutDeferral('decision_error', {
      missing: MORE_STEPS_QUESTION,
    });

  const bound = bindOption(option, answers);
  if (isErr(bound)) return bound;
  const fromSnapshot = bound.value.snapshotBound[0];
  if (afterStateChange && fromSnapshot !== undefined)
    return keepLayoutDeferral('parameter_missing', {
      reason: 'stale_snapshot',
      parameter: fromSnapshot,
    });
  return ok({
    pick: {
      instanceId: option.instance.instanceId,
      vesselId: option.instance.vesselId,
      action: option.definition.name,
      parameters: bound.value.parameters,
    },
    ...(option.definition.transitionsTo && {
      transitionsTo: option.definition.transitionsTo,
    }),
    changesState: (option.definition.effect ?? 'any') === 'any',
    referents: Object.keys(option.referentValues),
    moreSteps: isYes(moreSteps),
  });
}

function actionOptions(
  scene: Scene,
  variants: ReadonlyMap<InstanceId, VariantName>,
  boundReferents: ReadonlySet<string>,
): ActionOption[] {
  const { input, ctx, reason, visible } = scene;
  const { request } = input;
  const snapshot = enumSnapshotOf(request, ctx);
  const options: ActionOption[] = [];
  for (const current of declaredInstances(request, scene.layout)) {
    if (!visible.has(current.instanceId)) continue;
    const instance = {
      ...current,
      variant: variants.get(current.instanceId) ?? current.variant,
    };
    for (const definition of legalActions(
      instance.vesselId,
      instance.variant,
      request.vessels,
    )) {
      const key = `a${options.length}`;
      const parameters = definition.parameters ?? [];
      const referents = parameters.flatMap((parameter) => {
        const referent = referentValue(parameter, reason, snapshot);
        return referent === undefined ? [] : [{ parameter, ...referent }];
      });
      const reusable = referents.filter(({ parameter }) =>
        boundReferents.has(parameter.name),
      );
      const exact = referents.filter(
        ({ parameter }) => !boundReferents.has(parameter.name),
      );
      const referentValues = Object.fromEntries(
        exact.map(({ parameter, value }) => [parameter.name, value]),
      );
      const asked = parameters.filter(
        (parameter) => !Object.hasOwn(referentValues, parameter.name),
      );
      const { slots, questions } = withReferentChoices(
        parameterQuestions(
          asked,
          key,
          parameterLead(instance, definition),
          reason.intent,
          snapshot,
        ),
        reusable,
      );
      options.push({
        key,
        instance,
        definition,
        slots,
        questions,
        referentValues,
        snapshotReferents: exact
          .filter((referent) => referent.fromSnapshot)
          .map(({ parameter }) => parameter.name),
      });
    }
  }
  return options;
}

// A referent an earlier step bound may or may not be what a later step means,
// so it is offered as a choice there rather than bound or withheld. An enum
// referent is already one of the listed values.
function withReferentChoices(
  asked: ReturnType<typeof parameterQuestions>,
  reusable: readonly { parameter: ActionParameter; value: unknown }[],
): ReturnType<typeof parameterQuestions> {
  const questions: Record<string, Question> = { ...asked.questions };
  const slots = asked.slots.map((slot) => {
    const referent = reusable.find(
      ({ parameter }) => parameter.name === slot.name,
    );
    const question = questions[slot.id];
    if (
      !referent ||
      slot.pending.enum !== undefined ||
      question?.type !== 'choice' ||
      slot.candidates.some((candidate) => jsonEqual(candidate, referent.value))
    )
      return slot;
    const choiceId = `v${slot.candidates.length}`;
    questions[slot.id] = {
      ...question,
      criteria: {
        [choiceId]: JSON.stringify(referent.value),
        ...question.criteria,
      },
    };
    return { ...slot, candidates: [...slot.candidates, referent.value] };
  });
  return { slots, questions };
}

interface BoundOption {
  readonly parameters: Readonly<Record<string, unknown>>;
  readonly snapshotBound: readonly string[];
}

function bindOption(
  option: ActionOption,
  answers: Readonly<Record<string, Answer>>,
): Result<BoundOption, Deferred> {
  const choices: Record<string, string> = {};
  for (const slot of option.slots) {
    const answer = answers[slot.id];
    if (!answer)
      return keepLayoutDeferral('decision_error', { missing: slot.id });
    const question = option.questions[slot.id];
    if (
      question?.type !== 'choice' ||
      !Object.hasOwn(question.criteria, answer.choice)
    )
      return keepLayoutDeferral('decision_error', {
        question: slot.id,
        choice: answer.choice,
      });
    const optional =
      option.definition.parameters?.find(
        (parameter) => parameter.name === slot.name,
      )?.required === false;
    choices[slot.id] =
      optional && answer.choice === 'not_stated' ? 'omit' : answer.choice;
  }
  const bound = bindParameterChoices(option.slots, choices);
  const generated = bound.pending[0];
  if (generated)
    return keepLayoutDeferral('parameter_needs_generated_text', {
      parameter: generated.name,
    });
  const missing = bound.missing[0];
  if (missing)
    return keepLayoutDeferral('parameter_missing', {
      parameter: missing.name,
    });
  return ok({
    parameters: { ...option.referentValues, ...bound.params },
    snapshotBound: [
      ...option.snapshotReferents,
      ...option.slots
        .filter(
          (slot) =>
            slot.pending.enum !== undefined &&
            Object.hasOwn(bound.params, slot.name),
        )
        .map((slot) => slot.name),
    ],
  });
}

function validated(
  request: ChartRequest,
  ctx: StageContext,
  layout: TilingLayout,
  picks: readonly KeepLayoutPick[],
  userMessage: string | undefined,
): Outcome {
  const base = {
    type: 'plan' as const,
    rationale: `Planned by the Jev keep-layout tier on the current layout: ${picks
      .map((pick) => `${pick.action} on ${pick.instanceId}`)
      .join(', ')}.`,
    executionPlan: picks.map((pick) => ({
      instanceId: pick.instanceId,
      action: pick.action,
      ...(Object.keys(pick.parameters).length > 0 && {
        paramsJson: JSON.stringify(pick.parameters),
      }),
    })),
    layout: {
      tree: layout.tree,
      instances: declaredInstances(request, layout),
    },
  };
  const candidate =
    userMessage === undefined
      ? (base as unknown as ReplylessCandidate)
      : ({ ...base, userMessage } as unknown as PlannerCandidate);
  const report =
    userMessage === undefined
      ? ctx.validate(candidate as ReplylessCandidate)
      : ctx.validate(candidate as PlannerCandidate);
  if (isErr(report))
    return keepLayoutDeferral('validation_rejected', {
      error: report.error._tag,
    });
  const { counts, retryHint, feedback } = report.value.diagnostics;
  if (
    retryHint.recommend ||
    counts.skippedActions > 0 ||
    counts.droppedLayoutEntries > 0
  )
    return keepLayoutDeferral('validation_rejected', {
      feedback: feedback.slice(0, 200),
    });
  return ok(candidate);
}

async function askWithTimeout(
  ask: Ask,
  evaluation: Parameters<Ask>[1],
  ctx: StageContext,
  timeoutMs: number,
  turn: TurnRecord,
): Promise<Result<Reply, Deferred | CancellationError>> {
  const started = performance.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const deadline = new Promise<typeof TIMED_OUT | typeof ABORTED>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), timeoutMs);
    onAbort = () => resolve(ABORTED);
    ctx.signal?.addEventListener('abort', onAbort, { once: true });
  });
  let result:
    | Result<Reply, Deferred | CancellationError>
    | typeof TIMED_OUT
    | typeof ABORTED
    | typeof THREW;
  try {
    result = await Promise.race([
      ask(KEEP_LAYOUT_SOURCE, evaluation, ctx),
      deadline,
    ]);
  } catch {
    result = THREW;
  } finally {
    clearTimeout(timer);
    if (onAbort) ctx.signal?.removeEventListener('abort', onAbort);
    turn.recordDecision(started);
  }
  if (result === ABORTED || ctx.signal?.aborted) return cancelled(ctx.signal);
  if (result === TIMED_OUT)
    return keepLayoutDeferral('decision_timeout', { timeoutMs });
  if (result === THREW)
    return keepLayoutDeferral('decision_error', {
      provider: 'transport_error',
    });
  if (!isErr(result)) return result;
  if (!isDeferred(result.error)) return result;
  if (result.error.code === 'provider_timeout')
    return keepLayoutDeferral('decision_timeout', { timeoutMs });
  return keepLayoutDeferral('decision_error', {
    provider: result.error.code ?? result.error.reason,
  });
}

const TIMED_OUT = Symbol('timed out');
const ABORTED = Symbol('aborted');
const THREW = Symbol('threw');

function cancelled(
  signal: AbortSignal | undefined,
): Result<never, CancellationError> {
  return err(
    cancellationError('keep-layout decision cancelled', signal?.reason),
  );
}

function validTimeout(timeoutMs: number): number {
  if (
    !Number.isInteger(timeoutMs) ||
    timeoutMs <= 0 ||
    timeoutMs > MAX_TIMER_MS
  )
    throw new Error(
      `jevKeepLayout: timeoutMs must be a positive integer no larger than ${MAX_TIMER_MS}, got ${timeoutMs}`,
    );
  return timeoutMs;
}

function keepLayoutDeferral(
  code: KeepLayoutDeferralCode,
  detail?: Record<string, JsonValue>,
): Result<never, Deferred<KeepLayoutDeferralCode>> {
  return err(
    deferred({ source: KEEP_LAYOUT_SOURCE, code, ...(detail && { detail }) }),
  );
}

function referentValue(
  parameter: ActionParameter,
  reason: UserIntentReason,
  snapshot: Parameters<typeof enumValues>[1],
): { readonly value: unknown; readonly fromSnapshot: boolean } | undefined {
  const referents = reason.referents;
  if (!referents || !Object.hasOwn(referents, parameter.name)) return undefined;
  const value = referents[parameter.name];
  if (!matchesType(parameter, value)) return undefined;
  const allowed = enumValues(parameter, snapshot);
  if (allowed.length === 0) return { value, fromSnapshot: false };
  return allowed.some((entry) => jsonEqual(entry, value))
    ? { value, fromSnapshot: true }
    : undefined;
}

function matchesType(parameter: ActionParameter, value: unknown): boolean {
  switch (parameter.type) {
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'object':
      return (
        typeof value === 'object' && value !== null && !Array.isArray(value)
      );
    default:
      return typeof value === parameter.type;
  }
}

type DeclaredInstance = Pick<
  VesselInstanceSnapshot,
  'instanceId' | 'vesselId' | 'variant'
>;

function declaredInstances(
  request: ChartRequest,
  layout: TilingLayout,
): DeclaredInstance[] {
  const declared = new Map<InstanceId, VesselInstanceSnapshot>();
  for (const instance of [...request.instances, ...layout.instances])
    if (!declared.has(instance.instanceId))
      declared.set(instance.instanceId, instance);
  return [...declared.values()].map(({ instanceId, vesselId, variant }) => ({
    instanceId,
    vesselId,
    variant,
  }));
}

function parameterLead(
  instance: DeclaredInstance,
  definition: VesselAction,
): string {
  return `If the action is ${definition.name} on ${instance.instanceId}`;
}

function actionQuestion(
  options: readonly ActionOption[],
  continuing: boolean,
): Question {
  return choice(
    continuing
      ? 'The planned actions are listed in order and run before this one, and the listed Vessel views already reflect them. Which single action, offered by a Vessel on screen in that view, carries out the next step of the latest intent?'
      : 'Which single action, offered by a Vessel on screen in its current view, carries out the latest intent?',
    {
      ...(continuing && {
        [DONE]:
          'Every step the latest intent asks for is already among the planned actions.',
      }),
      ...Object.fromEntries(
        options.map((option) => [
          option.key,
          `${option.instance.instanceId}, currently ${option.instance.variant}: ${option.definition.name}. ${option.definition.description}${option.definition.transitionsTo ? ` Switches it to its ${option.definition.transitionsTo} view.` : ''}`,
        ]),
      ),
      [NOT_ON_SCREEN]:
        'The intent is about a Vessel that is not on screen right now.',
      [NOT_OFFERED]:
        'A Vessel on screen would handle it, but none of its actions listed here does it in its current view.',
      [SEVERAL_FIT]:
        'More than one listed action could be what the intent means, and nothing in the intent decides between them.',
    },
  );
}

const SCREEN: Question = noul(
  'Does the latest intent ask to change the screen itself: show, hide, add, remove, enlarge, shrink, move or rearrange Vessels?',
);

const MORE_STEPS: Question = noul(
  'Does the latest intent need more than one action, for example two things joined by "and" or "then", or a step that only becomes possible after the first action changes a view?',
);

const STILL_MORE_STEPS: Question = noul(
  'After the planned actions and the one picked now, does the latest intent still need another action?',
);

function isYes(answer: Answer): boolean {
  return (answer.probability ?? 0) >= YES_THRESHOLD;
}

class TurnRecord {
  decisionMs: number | undefined;
  decisions = 0;
  picks: readonly KeepLayoutPick[] = [];

  constructor(
    private readonly input: PlanningInput,
    private readonly ctx: StageContext,
  ) {}

  recordDecision(started: number): void {
    this.decisions += 1;
    this.decisionMs =
      (this.decisionMs ?? 0) + Math.round(performance.now() - started);
  }

  finish(outcome: Outcome): void {
    const deferral =
      isErr(outcome) && isDeferred(outcome.error) ? outcome.error : undefined;
    this.ctx.logger.info('jev.keep_layout', {
      messageId: this.input.messageId,
      outcome: isErr(outcome)
        ? deferral
          ? 'deferred'
          : outcome.error._tag
        : 'planned',
      ...(deferral && { code: deferral.code, detail: deferral.detail }),
      ...(this.decisionMs !== undefined && { decisionMs: this.decisionMs }),
      decisions: this.decisions,
      picks: this.picks.map((pick) => `${pick.instanceId}.${pick.action}`),
    });
  }
}

function jsonEqual(left: unknown, right: unknown): boolean {
  const pending: [unknown, unknown][] = [[left, right]];
  for (let pair = pending.pop(); pair; pair = pending.pop()) {
    const [a, b] = pair;
    if (Object.is(a, b)) continue;
    if (
      a === null ||
      b === null ||
      typeof a !== 'object' ||
      typeof b !== 'object'
    )
      return false;
    if (Array.isArray(a) || Array.isArray(b)) {
      if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length)
        return false;
      a.forEach((item, index) => pending.push([item, b[index]]));
      continue;
    }
    const aRecord = a as Record<string, unknown>;
    const bRecord = b as Record<string, unknown>;
    const keys = Object.keys(aRecord);
    if (
      keys.length !== Object.keys(bRecord).length ||
      keys.some((key) => !Object.hasOwn(bRecord, key))
    )
      return false;
    for (const key of keys) pending.push([aRecord[key], bRecord[key]]);
  }
  return true;
}
