import { describe, expect, test } from 'bun:test';

import {
  createEngine,
  type Deferred,
  type Instrument,
  isDeferred,
  type PlannerOutput,
  type PlanningInput,
  type Stage,
  type StageError,
  withFallback,
} from '@maelstrom-co/engine';
import {
  type ChartRequest,
  ChartRequestMessage,
  err,
  isErr,
  isOk,
  MessageId,
  ok,
  type Result,
  SessionId,
  type UpdateReason,
  type Vessel,
} from '@maelstrom-co/protocol';

import {
  acceptAll,
  makeContext,
  makeInput,
  makeRequest,
  plain,
  spyLogger,
  vessels,
} from '../__test-helpers__/fixtures.js';
import { fallbackCandidate } from '../__test-helpers__/poc-fixtures.js';
import {
  optionContaining,
  type Payload,
  type Script,
  scriptedAsk,
} from '../__test-helpers__/scripted-fetch.js';
import {
  buildJevKeepLayoutPlanner,
  KEEP_LAYOUT_DEFERRAL_CODES,
  type KeepLayoutDeferralCode,
  type KeepLayoutPicks,
} from './jev-keep-layout.js';

const ADD_TASK = 'tasks-main, currently list: addTask.';

describe('jevKeepLayoutPlanner', () => {
  test('plans one Action on the current layout in exactly one call', async () => {
    const request = makeRequest('add a task buy milk');
    const { result, calls } = await plan(request, (payload) => ({
      choices: pickAddTask(payload, '"buy milk"'),
    }));

    expect(calls).toHaveLength(1);
    const candidate = shipped(result);
    const { type: _type, ...currentLayout } = plain(request.layout) as {
      type: string;
    };
    expect(candidate.layout).toEqual(currentLayout as never);
    expect(candidate.executionPlan).toEqual([
      {
        instanceId: 'tasks-main',
        action: 'addTask',
        paramsJson: JSON.stringify({ title: 'buy milk' }),
      },
    ]);
    expect(candidate.rationale).toContain('keep-layout');
  });

  test('ships a side-effect Action Jev picks, with no effect gate', async () => {
    const effectful = vessels.map((vessel) =>
      vessel.id === 'tasks' ? withEffect(vessel, 'addTask', 'any') : vessel,
    );
    const request = makeRequest('add a task buy milk', { vessels: effectful });
    const { result } = await plan(request, (payload) => ({
      choices: pickAddTask(payload, '"buy milk"'),
    }));

    expect(shipped(result).executionPlan).toHaveLength(1);
  });

  test('binds a parameter from referents with its exact value', async () => {
    const request = makeRequest([
      {
        type: 'user_intent',
        intent: 'tick that one off',
        referents: { title: 'Send invoice' },
      },
    ] as UpdateReason[]);
    const { result, calls } = await plan(request, (payload) => ({
      choices: {
        action: optionContaining(
          payload,
          'action',
          'tasks-main, currently list: checkTask.',
        ),
      },
    }));

    expect(Object.keys(calls[0]?.questions ?? {})).not.toContain(
      `${optionContaining(calls[0] as Payload, 'action', 'checkTask.')}/title`,
    );
    expect(shipped(result).executionPlan).toEqual([
      {
        instanceId: 'tasks-main',
        action: 'checkTask',
        paramsJson: JSON.stringify({ title: 'Send invoice' }),
      },
    ]);
  });

  test('binds an enumerated parameter from the intent text', async () => {
    const request = makeRequest('tick off send invoice');
    const { result } = await plan(request, (payload) => {
      const action = optionContaining(payload, 'action', 'checkTask.');
      return {
        choices: {
          action,
          [`${action}/title`]: optionContaining(
            payload,
            `${action}/title`,
            '"Send invoice"',
          ),
        },
      };
    });

    expect(shipped(result).executionPlan[0]?.paramsJson).toBe(
      JSON.stringify({ title: 'Send invoice' }),
    );
  });

  describe('reply', () => {
    const answer: Script = (payload) => ({
      choices: pickAddTask(payload, '"buy milk"'),
    });

    test('defaults to a generic userMessage', async () => {
      const { result } = await plan(makeRequest('add a task buy milk'), answer);
      expect(shipped(result).userMessage).toBe('Done.');
    });

    test('uses the reply hook, which receives the picks', async () => {
      const seen: KeepLayoutPicks[] = [];
      const request = makeRequest('add a task buy milk');
      const { result } = await plan(request, answer, {
        reply: (picks) => {
          seen.push(picks);
          return `Added ${String(picks.picks[0]?.parameters.title)}.`;
        },
      });

      expect(shipped(result).userMessage).toBe('Added buy milk.');
      expect(plain(seen[0]?.picks)).toEqual([
        {
          instanceId: 'tasks-main',
          vesselId: 'tasks',
          action: 'addTask',
          parameters: { title: 'buy milk' },
        },
      ]);
      expect(seen[0]?.request).toBe(request);
    });

    test('omits the userMessage under skipReply and skips the hook', async () => {
      let hookCalls = 0;
      const request = {
        ...makeRequest('add a task buy milk'),
        skipReply: true,
      };
      const { result } = await plan(request, answer, {
        reply: () => {
          hookCalls += 1;
          return 'never';
        },
      });

      expect(shipped(result)).not.toHaveProperty('userMessage');
      expect(hookCalls).toBe(0);
    });
  });

  describe('deferrals', () => {
    test('exports every code it defers with', () => {
      expect<string[]>([...KEEP_LAYOUT_DEFERRAL_CODES].sort()).toEqual(
        [
          'action_not_offered_at_variant',
          'ambiguous_target',
          'decision_error',
          'decision_timeout',
          'layout_no_longer_fits',
          'no_visible_actions',
          'not_single_user_intent',
          'parameter_missing',
          'parameter_needs_generated_text',
          'screen_must_change',
          'sequence_too_long',
          'target_not_visible',
          'validation_rejected',
        ].sort(),
      );
    });

    test('not_single_user_intent: a resize turn, with no call', async () => {
      const request = makeRequest([
        { type: 'user_intent', intent: 'add a task' },
        {
          type: 'chart_resize',
          previous: { columns: 30, rows: 18 },
          current: { columns: 24, rows: 18 },
        },
      ] as UpdateReason[]);
      await expectDeferral(request, 'not_single_user_intent', 0);
    });

    test('layout_no_longer_fits: a grid layout, with no call', async () => {
      const request = makeRequest('add a task', { layoutMode: 'grid' });
      const deferral = await expectDeferral(
        request,
        'layout_no_longer_fits',
        0,
      );
      expect(deferral.detail).toEqual({ reason: 'not_tiling' });
    });

    test('no_visible_actions: nothing on screen offers an Action, with no call', async () => {
      const inert = vessels.map((vessel) => withoutActions(vessel));
      await expectDeferral(
        makeRequest('add a task', { vessels: inert }),
        'no_visible_actions',
        0,
      );
    });

    test('screen_must_change', async () => {
      await expectDeferral(
        makeRequest('make the calendar bigger'),
        'screen_must_change',
        1,
        () => ({
          choices: {},
          nouls: { screen: 0.9 },
        }),
      );
    });

    test('target_not_visible', async () => {
      await expectDeferral(
        makeRequest('open my journal entry'),
        'target_not_visible',
        1,
        () => ({
          choices: { action: 'not_on_screen' },
        }),
      );
    });

    test('action_not_offered_at_variant', async () => {
      await expectDeferral(
        makeRequest('show the weekly forecast list'),
        'action_not_offered_at_variant',
        1,
        () => ({
          choices: { action: 'not_offered' },
        }),
      );
    });

    test('ambiguous_target: several actions fit', async () => {
      await expectDeferral(
        makeRequest('add it'),
        'ambiguous_target',
        1,
        () => ({
          choices: { action: 'several_fit' },
        }),
      );
    });

    test('ambiguous_target: low confidence pick', async () => {
      await expectDeferral(
        makeRequest('add it'),
        'ambiguous_target',
        1,
        (payload) => ({
          choices: pickAddTask(payload, '"add it"'),
          confidence: 0.2,
        }),
      );
    });

    test('sequence_too_long', async () => {
      await expectDeferral(
        makeRequest('add a task buy milk and tick it'),
        'sequence_too_long',
        1,
        (payload) => ({
          choices: pickAddTask(payload, '"buy milk"'),
          nouls: { more_steps: 0.9 },
        }),
      );
    });

    test('parameter_missing', async () => {
      await expectDeferral(
        makeRequest('add a task'),
        'parameter_missing',
        1,
        (payload) => {
          const action = optionContaining(payload, 'action', ADD_TASK);
          return { choices: { action, [`${action}/title`]: 'not_stated' } };
        },
      );
    });

    test('parameter_needs_generated_text', async () => {
      await expectDeferral(
        makeRequest('add a task about the meeting notes'),
        'parameter_needs_generated_text',
        1,
        (payload) => {
          const action = optionContaining(payload, 'action', ADD_TASK);
          return {
            choices: { action, [`${action}/title`]: 'stated_elsewhere' },
          };
        },
      );
    });

    test('layout_no_longer_fits: the picked Action opens a Variant too big for its cell', async () => {
      const request = makeRequest('open the entry Monday', {
        tree: ['V:1,1', 'ID:journal-main', 'ID:tasks-main'],
      });
      await expectDeferral(request, 'layout_no_longer_fits', 1, (payload) => {
        const action = optionContaining(
          payload,
          'action',
          'journal-main, currently list: openEntry.',
        );
        return {
          choices: {
            action,
            [`${action}/title`]: optionContaining(
              payload,
              `${action}/title`,
              '"Monday"',
            ),
          },
        };
      });
    });

    test('decision_timeout', async () => {
      await expectDeferral(
        makeRequest('add a task buy milk'),
        'decision_timeout',
        1,
        () => 'hang',
        {
          timeoutMs: 20,
        },
      );
    });

    test('decision_error: the provider fails', async () => {
      await expectDeferral(
        makeRequest('add a task buy milk'),
        'decision_error',
        1,
        () => ({
          status: 500,
        }),
      );
    });

    test('validation_rejected: validation fails', async () => {
      await expectDeferral(
        makeRequest('add a task buy milk'),
        'validation_rejected',
        1,
        (payload) => ({ choices: pickAddTask(payload, '"buy milk"') }),
        {
          validate: () =>
            err({ _tag: 'EngineError', message: 'bad plan' } as never),
        },
      );
    });

    test('validation_rejected: validation recommends a retry', async () => {
      await expectDeferral(
        makeRequest('add a task buy milk'),
        'validation_rejected',
        1,
        (payload) => ({ choices: pickAddTask(payload, '"buy milk"') }),
        {
          validate: (candidate) => {
            const report = acceptAll(candidate as never);
            if (!isOk(report)) return report;
            return ok({
              ...report.value,
              diagnostics: {
                ...report.value.diagnostics,
                retryHint: { severity: 'high', recommend: true },
              },
            } as never);
          },
        },
      );
    });
  });

  test('an aborted signal stops the call and returns no candidate', async () => {
    const controller = new AbortController();
    const { result, calls } = await plan(
      makeRequest('add a task buy milk'),
      () => {
        queueMicrotask(() => controller.abort(new Error('user left')));
        return 'hang';
      },
      { signal: controller.signal, timeoutMs: 5000 },
    );

    expect(calls).toHaveLength(1);
    expect(isErr(result)).toBe(true);
    if (isErr(result)) expect(result.error._tag).toBe('CancellationError');
  });

  describe('composed with withFallback in the Engine', () => {
    test('a handled request ships through validation without the fallback', async () => {
      const { result, fallbackInputs } = await engineRun(
        makeRequest('add a task buy milk'),
        (payload) => ({ choices: pickAddTask(payload, '"buy milk"') }),
      );

      expect(fallbackInputs).toHaveLength(0);
      const response = engineResponse(result);
      expect(response.executionPlan).toEqual([
        {
          instanceId: 'tasks-main',
          action: 'addTask',
          params: { title: 'buy milk' },
        },
      ]);
      expect(response.userMessage).toBe('Done.');
    });

    test('a deferred request reaches the fallback with its code recorded', async () => {
      const { result, fallbackInputs, events } = await engineRun(
        makeRequest('make the calendar bigger'),
        () => ({ choices: {}, nouls: { screen: 0.9 } }),
      );

      expect(fallbackInputs).toHaveLength(1);
      expect(engineResponse(result).userMessage).toBe('from the fallback');
      const deferredEvent = events.find(
        (event) => event.name === 'planner.deferred',
      );
      expect(deferredEvent?.attrs['maelstrom.deferral.code']).toBe(
        'screen_must_change',
      );
      expect(deferredEvent?.attrs['maelstrom.deferral.source']).toBe(
        'jevKeepLayout',
      );
    });
  });
});

interface PlanOptions {
  readonly reply?: (picks: KeepLayoutPicks) => string;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly validate?: Parameters<typeof makeContext>[1] extends infer O
    ? O extends { readonly validate?: infer V }
      ? V
      : never
    : never;
}

async function plan(
  request: ChartRequest,
  script: Script,
  options: PlanOptions = {},
) {
  const { ask, calls } = scriptedAsk(script, { timeoutMs: 5000 });
  const planner = buildJevKeepLayoutPlanner(
    { ask },
    {
      ...(options.timeoutMs !== undefined && { timeoutMs: options.timeoutMs }),
      ...(options.reply && { reply: options.reply }),
    },
  );
  const input = makeInput(request);
  const result = await planner(
    input,
    makeContext(input, {
      ...(options.signal && { signal: options.signal }),
      ...(options.validate && { validate: options.validate }),
    }),
  );
  return { result, calls };
}

async function expectDeferral(
  request: ChartRequest,
  code: KeepLayoutDeferralCode,
  expectedCalls: number,
  script: Script = () => ({ choices: {} }),
  options: PlanOptions = {},
): Promise<Deferred> {
  const { result, calls } = await plan(request, script, options);
  const deferral = deferralFrom(result);
  expect(deferral.source).toBe('jevKeepLayout');
  expect(deferral.code).toBe(code);
  expect(deferral.reason).toBe(`jevKeepLayout/${code}`);
  expect(calls).toHaveLength(expectedCalls);
  return deferral;
}

function deferralFrom(result: Result<unknown, StageError>): Deferred {
  if (isOk(result) || !isDeferred(result.error))
    throw new Error(`expected a deferral, got ${JSON.stringify(result)}`);
  return result.error;
}

function shipped(result: Result<PlannerOutput, StageError>) {
  if (!isOk(result) || result.value.type !== 'plan')
    throw new Error(`expected a plan, got ${JSON.stringify(result)}`);
  return plain(result.value) as {
    readonly userMessage?: string;
    readonly rationale: string;
    readonly executionPlan: readonly {
      readonly instanceId: string;
      readonly action: string;
      readonly paramsJson?: string;
    }[];
    readonly layout: unknown;
  };
}

function pickAddTask(payload: Payload, titleOption: string) {
  const action = optionContaining(payload, 'action', ADD_TASK);
  return {
    action,
    [`${action}/title`]: optionContaining(
      payload,
      `${action}/title`,
      titleOption,
    ),
    [`${action}/urgent`]: 'omit',
  };
}

function withEffect(
  vessel: Vessel,
  actionName: string,
  effect: 'none' | 'idempotent' | 'any',
): Vessel {
  return {
    ...vessel,
    variants: Object.fromEntries(
      Object.entries(vessel.variants).map(([name, variant]) => [
        name,
        {
          ...variant,
          actions: variant.actions.map((action) =>
            action.name === actionName ? { ...action, effect } : action,
          ),
        },
      ]),
    ),
  };
}

function withoutActions(vessel: Vessel): Vessel {
  return {
    ...vessel,
    variants: Object.fromEntries(
      Object.entries(vessel.variants).map(([name, variant]) => [
        name,
        { ...variant, actions: [] },
      ]),
    ),
  };
}

async function engineRun(request: ChartRequest, script: Script) {
  const { ask } = scriptedAsk(script, { timeoutMs: 5000 });
  const fallbackInputs: PlanningInput[] = [];
  const fallback: Stage<PlanningInput, PlannerOutput> = async (input) => {
    fallbackInputs.push(input);
    return ok(fallbackCandidate(input.request));
  };
  const events: { name: string; attrs: Record<string, unknown> }[] = [];
  const instrument: Instrument = {
    stage: (_name, stage) => stage,
    event: (name, attrs) => events.push({ name, attrs }),
  };
  const engine = createEngine({
    planner: withFallback(buildJevKeepLayoutPlanner({ ask }), fallback),
    retry: false,
    logger: spyLogger().logger,
    instrument,
  });
  const result = await engine.handle(
    ChartRequestMessage({
      sessionId: SessionId('keep-layout'),
      id: MessageId('turn-1'),
      request,
    }),
  );
  return { result, fallbackInputs, events };
}

function engineResponse(result: unknown) {
  const value = result as Result<{ type: string; response?: unknown }, unknown>;
  if (!isOk(value) || value.value.type !== 'chart_response')
    throw new Error(`expected a chart response, got ${JSON.stringify(result)}`);
  return plain(value.value.response) as {
    readonly userMessage?: string;
    readonly executionPlan: readonly unknown[];
  };
}
