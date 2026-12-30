import type { Ask } from '@maelstrom-co/planner-jev/_internal';
import { ok } from '@maelstrom-co/protocol';

import type {
  IdealParameterAnswer,
  IdealStep,
  KeepLayoutCase,
} from './keep-layout-case.js';

/**
 * A scripted {@link Ask} that answers the light tier's questions the way an
 * ideal decision model would for `testCase`, from its `ideal` answer or,
 * when that is unset, its first expected light sequence. It makes no
 * network call, so it measures the planner and the fixtures, never a
 * model. The step it answers is read from the request's planned Actions,
 * so one Ask serves every call of a sequence. The returned Ask rejects
 * when the case names an Action or a parameter value the light tier does
 * not offer as an option, or a parameter answer it does not know, and the
 * eval run reports that rejection as an `error` row.
 *
 * @throws {Error} When a `handoff` case has no `ideal` answer.
 */
export function idealAsk(testCase: KeepLayoutCase): Ask {
  const ideal = testCase.ideal ?? idealFromExpectation(testCase);
  return async (_stage, evaluation) => {
    const state = evaluation.state as {
      readonly plannedActions?: readonly unknown[];
    };
    const step = state.plannedActions?.length ?? 0;
    const answers: Record<string, ScriptedAnswer> = {
      screen: noul(ideal.kind === 'screen_change'),
      more_steps: noul(ideal.kind === 'steps' && step < ideal.steps.length - 1),
    };
    if (ideal.kind === 'choice') answers.action = choice(ideal.choice);
    else if (ideal.kind === 'screen_change')
      answers.action = choice('not_on_screen');
    else {
      const next = ideal.steps[step];
      if (next) Object.assign(answers, stepAnswers(testCase, evaluation, next));
      else answers.action = choice('done');
    }
    return ok({ answers, usage: { inputTokens: 0, outputTokens: 0 } });
  };
}

type Evaluation = Parameters<Ask>[1];

type ScriptedAnswer = {
  readonly choice: string;
  readonly confidence: number;
  readonly probability?: number;
};

const CONFIDENCE = 0.95;

function idealFromExpectation(testCase: KeepLayoutCase) {
  const sequence =
    testCase.expect.outcome === 'light'
      ? testCase.expect.sequences[0]
      : undefined;
  if (!sequence)
    throw new Error(`${testCase.id}: a hand-off case needs an ideal answer`);
  return { kind: 'steps' as const, steps: sequence };
}

function stepAnswers(
  testCase: KeepLayoutCase,
  evaluation: Evaluation,
  step: IdealStep,
): Record<string, ScriptedAnswer> {
  const actionOptions = criteriaOf(evaluation, 'action');
  const key = Object.entries(actionOptions).find(
    ([, text]) =>
      typeof text === 'string' &&
      text.startsWith(`${step.instanceId}, currently `) &&
      text.includes(`: ${step.action}. `),
  )?.[0];
  if (!key)
    throw new Error(
      `${testCase.id}: ${step.instanceId}.${step.action} is not an action option`,
    );
  const answers: Record<string, ScriptedAnswer> = { action: choice(key) };
  for (const id of Object.keys(evaluation.questions)) {
    if (!id.startsWith(`${key}/`)) continue;
    const name = id.slice(key.length + 1);
    answers[id] = choice(
      parameterChoice(testCase, step, name, criteriaOf(evaluation, id)),
    );
  }
  return answers;
}

function parameterChoice(
  testCase: KeepLayoutCase,
  step: IdealStep,
  name: string,
  options: Readonly<Record<string, unknown>>,
): string {
  const params = step.params ?? {};
  if (!Object.hasOwn(params, name))
    return Object.hasOwn(options, 'omit') ? 'omit' : 'not_stated';
  const value = params[name];
  if (isParameterAnswer(testCase, name, value)) return value.answer;
  const encoded = JSON.stringify(value);
  const key = Object.entries(options).find(
    ([option, text]) => option.startsWith('v') && text === encoded,
  )?.[0];
  if (!key)
    throw new Error(
      `${testCase.id}: ${step.action}.${name} offers no option ${encoded}`,
    );
  return key;
}

function criteriaOf(
  evaluation: Evaluation,
  id: string,
): Readonly<Record<string, unknown>> {
  const question = evaluation.questions[id];
  return question?.type === 'choice' ? question.criteria : {};
}

function isParameterAnswer(
  testCase: KeepLayoutCase,
  name: string,
  value: unknown,
): value is IdealParameterAnswer {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('answer' in value) ||
    Object.keys(value).length !== 1
  )
    return false;
  if (value.answer === 'stated_elsewhere' || value.answer === 'not_stated')
    return true;
  throw new Error(
    `${testCase.id}: parameter ${name} has unknown answer ${JSON.stringify(value.answer)}`,
  );
}

function choice(key: string): ScriptedAnswer {
  return { choice: key, confidence: CONFIDENCE };
}

function noul(yes: boolean): ScriptedAnswer {
  return {
    choice: yes ? 'yes' : 'no',
    confidence: CONFIDENCE,
    probability: yes ? 1 : 0,
  };
}
