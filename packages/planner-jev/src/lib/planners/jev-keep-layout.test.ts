import { describe, expect, test } from 'bun:test';

import {
  createEngine,
  type Deferred,
  deferred,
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
  scriptedFetch,
  TEST_MODEL,
} from '../__test-helpers__/scripted-fetch.js';
import type { Ask } from '../ask.js';
import {
  buildJevKeepLayoutPlanner,
  jevKeepLayoutPlanner,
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

    test('sequence_too_long: a chain still unfinished after three more calls', async () => {
      const deferral = await expectDeferral(
        makeRequest('flip the calendar between week and month four times'),
        'sequence_too_long',
        4,
        (payload, call) => ({
          choices: {
            action: optionContaining(
              payload,
              'action',
              call % 2 === 0
                ? 'calendar-main, currently month: showWeek.'
                : 'calendar-main, currently week: showMonth.',
            ),
          },
          nouls: { more_steps: 0.9 },
        }),
      );
      expect(deferral.detail).toEqual({ extraCalls: 3 });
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

    test.each([
      ['skips the Action', { skippedActions: 1, droppedLayoutEntries: 0 }],
      ['drops a layout entry', { skippedActions: 0, droppedLayoutEntries: 1 }],
    ])(
      'validation_rejected: validation %s with no retry recommended',
      async (_label, counts) => {
        await expectDeferral(
          makeRequest('add a task buy milk'),
          'validation_rejected',
          1,
          (payload) => ({ choices: pickAddTask(payload, '"buy milk"') }),
          { validate: withCounts(counts) },
        );
      },
    );

    test('decision_error: a parameter answer that is not an option of its question', async () => {
      const { ask: inner } = scriptedAsk(
        (payload) => ({ choices: pickAddTask(payload, '"buy milk"') }),
        { timeoutMs: 5000 },
      );
      let slot = '';
      const ask: Ask = async (source, evaluation, ctx) => {
        const reply = await inner(source, evaluation, ctx);
        if (isErr(reply)) return reply;
        const action = reply.value.answers.action?.choice ?? '';
        slot = `${action}/title`;
        const answer = reply.value.answers[slot];
        if (!answer) throw new Error(`no answer for ${slot}`);
        return ok({
          ...reply.value,
          answers: {
            ...reply.value.answers,
            [slot]: { ...answer, choice: 'v99' },
          },
        });
      };
      const result = await runPlanner(
        buildJevKeepLayoutPlanner({ ask }),
        makeRequest('add a task buy milk'),
      );
      const deferral = deferralFrom(result);
      expect(deferral.code).toBe('decision_error');
      expect(deferral.detail).toEqual({ question: slot, choice: 'v99' });
    });

    test('decision_timeout: an ask that never settles loses to the deadline', async () => {
      const ask: Ask = () => new Promise(() => {});
      const result = await runPlanner(
        buildJevKeepLayoutPlanner({ ask }, { timeoutMs: 20 }),
        makeRequest('add a task buy milk'),
      );
      const deferral = deferralFrom(result);
      expect(deferral.code).toBe('decision_timeout');
      expect(deferral.detail).toEqual({ timeoutMs: 20 });
    });
  });

  describe('timeoutMs', () => {
    test.each([-1, 0, Number.NaN, Number.POSITIVE_INFINITY, 800.5, 2 ** 31])(
      'rejects %p at construction',
      (timeoutMs) => {
        const { ask } = scriptedAsk(() => ({ choices: {} }));
        expect(() => buildJevKeepLayoutPlanner({ ask }, { timeoutMs })).toThrow(
          /timeoutMs/,
        );
        expect(() =>
          jevKeepLayoutPlanner({ timeoutMs, typesafe: typesafeOptions() }),
        ).toThrow(/timeoutMs/);
      },
    );

    test('accepts a positive integer', () => {
      const { ask } = scriptedAsk(() => ({ choices: {} }));
      expect(() =>
        buildJevKeepLayoutPlanner({ ask }, { timeoutMs: 800 }),
      ).not.toThrow();
      expect(() =>
        buildJevKeepLayoutPlanner({ ask }, { timeoutMs: 2_147_483_647 }),
      ).not.toThrow();
    });

    test('the planner timeout wins over the TypeSafe one and reaches the client', async () => {
      const { deferral, entries } = await timedOutTurn({
        timeoutMs: 30,
        typesafe: typesafeOptions({ timeoutMs: 5000 }),
      });
      expect(deferral.detail).toEqual({ timeoutMs: 30 });
      expect(providerFailureDetail(entries)).toBe('no reply within 30 ms');
    });

    test('the TypeSafe timeout applies to the deadline and the client when the planner sets none', async () => {
      const { deferral, entries } = await timedOutTurn({
        typesafe: typesafeOptions({ timeoutMs: 40 }),
      });
      expect(deferral.detail).toEqual({ timeoutMs: 40 });
      expect(providerFailureDetail(entries)).toBe('no reply within 40 ms');
    });

    test('a slow transport reports provider_timeout, not cancelled', async () => {
      const { deferral, entries } = await timedOutTurn({
        timeoutMs: 30,
        typesafe: typesafeOptions(),
      });
      expect(deferral.code).toBe('decision_timeout');
      expect(
        entries
          .filter((entry) => entry.msg === 'jev.call')
          .map((entry) => entry.data?.outcome),
      ).toEqual(['provider_timeout']);
    });
  });

  describe('continuation after a Variant change', () => {
    const SHOW_WEEK = 'calendar-main, currently month: showWeek.';
    const WEEK_ADD_EVENT = 'calendar-main, currently week: addEvent.';
    const standup = (intent: string) =>
      makeRequest([
        {
          type: 'user_intent',
          intent,
          referents: { title: 'Standup', time: '9:00' },
        },
      ] as UpdateReason[]);
    const firstPick = (payload: Payload) => ({
      choices: { action: optionContaining(payload, 'action', SHOW_WEEK) },
      nouls: { more_steps: 0.9 },
    });

    test('ships both Actions in order on the unchanged layout in two calls', async () => {
      const request = standup('show the week, then add standup at 9:00');
      const { result, calls } = await plan(request, (payload, call) =>
        call === 0
          ? firstPick(payload)
          : {
              choices: {
                action: optionContaining(payload, 'action', WEEK_ADD_EVENT),
              },
            },
      );

      expect(calls).toHaveLength(2);
      const candidate = shipped(result);
      expect(candidate.executionPlan).toEqual([
        { instanceId: 'calendar-main', action: 'showWeek' },
        {
          instanceId: 'calendar-main',
          action: 'addEvent',
          paramsJson: JSON.stringify({ title: 'Standup', time: '9:00' }),
        },
      ]);
      const { type: _type, ...currentLayout } = plain(request.layout) as {
        type: string;
      };
      expect(candidate.layout).toEqual(currentLayout as never);
    });

    test('offers the Actions of the new Variant and the planned picks to the next call', async () => {
      const { calls } = await plan(
        standup('show the week, then add standup at 9:00'),
        (payload, call) =>
          call === 0
            ? firstPick(payload)
            : {
                choices: {
                  action: optionContaining(payload, 'action', WEEK_ADD_EVENT),
                },
              },
      );

      const first = Object.values(calls[0]?.questions.action?.criteria ?? {});
      const next = calls[1] as Payload;
      const offered = Object.values(next.questions.action?.criteria ?? {});
      expect(first.some((text) => text.includes(WEEK_ADD_EVENT))).toBe(false);
      expect(
        offered.some((text) =>
          text.includes('calendar-main, currently week: showMonth.'),
        ),
      ).toBe(true);
      expect(offered.some((text) => text.includes(SHOW_WEEK))).toBe(false);
      expect(offered.some((text) => text.includes('journal-main'))).toBe(false);
      expect(next.state.plannedActions).toEqual([
        { instanceId: 'calendar-main', action: 'showWeek', parameters: {} },
      ]);
    });

    test('stops when the next call answers that nothing is left', async () => {
      const { result, calls } = await plan(
        makeRequest('show the week view'),
        (payload, call) =>
          call === 0 ? firstPick(payload) : { choices: { action: 'done' } },
      );

      expect(calls).toHaveLength(2);
      expect(shipped(result).executionPlan).toEqual([
        { instanceId: 'calendar-main', action: 'showWeek' },
      ]);
    });

    test('an uncertain answer that nothing is left defers and ships nothing', async () => {
      const deferral = await expectDeferral(
        makeRequest('show the week, then add an event'),
        'ambiguous_target',
        2,
        (payload, call) =>
          call === 0
            ? firstPick(payload)
            : { choices: { action: 'done' }, confidence: 0.4 },
      );
      expect(deferral.detail).toEqual({ confidence: 0.4 });
    });

    test('a failed step defers with its own code and ships nothing', async () => {
      await expectDeferral(
        makeRequest('show the week, then add an event'),
        'parameter_missing',
        2,
        (payload, call) => {
          if (call === 0) return firstPick(payload);
          const action = optionContaining(payload, 'action', WEEK_ADD_EVENT);
          return {
            choices: { action, [`${action}/title`]: 'not_stated' },
          };
        },
      );
    });

    test('a step that times out defers decision_timeout', async () => {
      await expectDeferral(
        makeRequest('show the week, then add an event'),
        'decision_timeout',
        2,
        (payload, call) => (call === 0 ? firstPick(payload) : 'hang'),
        { timeoutMs: 50 },
      );
    });

    test('a step that targets a hidden Vessel defers target_not_visible', async () => {
      await expectDeferral(
        makeRequest('show the week, then open my journal'),
        'target_not_visible',
        2,
        (payload, call) =>
          call === 0
            ? firstPick(payload)
            : { choices: { action: 'not_on_screen' } },
      );
    });

    test('a referent an earlier step bound is asked again for a later step', async () => {
      const request = makeRequest([
        {
          type: 'user_intent',
          intent: 'add a task buy milk, then add a task buy eggs',
          referents: { title: 'buy milk' },
        },
      ] as UpdateReason[]);
      const { result, calls } = await plan(request, (payload, call) => {
        const action = optionContaining(payload, 'action', ADD_TASK);
        if (call === 0)
          return {
            choices: { action, [`${action}/urgent`]: 'omit' },
            nouls: { more_steps: 0.9 },
          };
        return { choices: pickAddTask(payload, '"buy eggs"') };
      });

      const addTask = optionContaining(calls[1] as Payload, 'action', ADD_TASK);
      expect(Object.keys(calls[1]?.questions ?? {})).toContain(
        `${addTask}/title`,
      );
      expect(shipped(result).executionPlan).toEqual([
        {
          instanceId: 'tasks-main',
          action: 'addTask',
          paramsJson: JSON.stringify({ title: 'buy milk' }),
        },
        {
          instanceId: 'tasks-main',
          action: 'addTask',
          paramsJson: JSON.stringify({ title: 'buy eggs' }),
        },
      ]);
    });

    test('a referent an earlier step bound stays selectable for a later step', async () => {
      const payload = { tasks: [{ title: 'buy milk' }] };
      const IMPORT_TASKS = 'tasks-main, currently list: importTasks.';
      const request = makeRequest([
        {
          type: 'user_intent',
          intent: 'validate this payload, then import it',
          referents: { payload },
        },
      ] as UpdateReason[]);
      const { result, calls } = await plan(request, (questions, call) => {
        const action = optionContaining(questions, 'action', IMPORT_TASKS);
        if (call === 0)
          return { choices: { action }, nouls: { more_steps: 0.9 } };
        return {
          choices: {
            action,
            [`${action}/payload`]: optionContaining(
              questions,
              `${action}/payload`,
              JSON.stringify(payload),
            ),
          },
        };
      });

      expect(calls).toHaveLength(2);
      expect(shipped(result).executionPlan).toEqual([
        {
          instanceId: 'tasks-main',
          action: 'importTasks',
          paramsJson: JSON.stringify({ payload }),
        },
        {
          instanceId: 'tasks-main',
          action: 'importTasks',
          paramsJson: JSON.stringify({ payload }),
        },
      ]);
    });

    describe('after an earlier step with effect any', () => {
      const CHECK_TASK = 'tasks-main, currently list: checkTask.';
      const addThenCheck: Script = (payload, call) => {
        if (call === 0)
          return {
            choices: pickAddTask(payload, '"buy milk"'),
            nouls: { more_steps: 0.9 },
          };
        const action = optionContaining(payload, 'action', CHECK_TASK);
        return {
          choices: {
            action,
            [`${action}/title`]: optionContaining(
              payload,
              `${action}/title`,
              '"Buy milk"',
            ),
          },
        };
      };

      test('a step binding an enum value from the store snapshot defers and ships nothing', async () => {
        const deferral = await expectDeferral(
          makeRequest('add a task buy milk, then tick it off'),
          'parameter_missing',
          2,
          addThenCheck,
        );
        expect(deferral.detail).toEqual({
          reason: 'stale_snapshot',
          parameter: 'title',
        });
      });

      test('a step binding a referent checked against the store snapshot defers', async () => {
        const showWeekAny = vessels.map((vessel) =>
          vessel.id === 'calendar'
            ? withEffect(vessel, 'showWeek', 'any')
            : vessel,
        );
        const request = makeRequest(
          [
            {
              type: 'user_intent',
              intent: 'show the week, then tick off buy milk',
              referents: { title: 'Buy milk' },
            },
          ] as UpdateReason[],
          { vessels: showWeekAny },
        );
        const deferral = await expectDeferral(
          request,
          'parameter_missing',
          2,
          (payload, call) => {
            if (call === 0)
              return {
                choices: {
                  action: optionContaining(
                    payload,
                    'action',
                    'calendar-main, currently month: showWeek.',
                  ),
                },
                nouls: { more_steps: 0.9 },
              };
            return {
              choices: {
                action: optionContaining(payload, 'action', CHECK_TASK),
              },
            };
          },
        );
        expect(deferral.detail).toEqual({
          reason: 'stale_snapshot',
          parameter: 'title',
        });
      });

      test('the same binding ships after an idempotent step', async () => {
        const idempotent = vessels.map((vessel) =>
          vessel.id === 'calendar'
            ? withEffect(vessel, 'showWeek', 'idempotent')
            : vessel,
        );
        const { result } = await plan(
          makeRequest('show the week, then tick off Buy milk', {
            vessels: idempotent,
          }),
          (payload, call) => {
            if (call === 0)
              return {
                choices: {
                  action: optionContaining(
                    payload,
                    'action',
                    'calendar-main, currently month: showWeek.',
                  ),
                },
                nouls: { more_steps: 0.9 },
              };
            const action = optionContaining(payload, 'action', CHECK_TASK);
            return {
              choices: {
                action,
                [`${action}/title`]: optionContaining(
                  payload,
                  `${action}/title`,
                  '"Buy milk"',
                ),
              },
            };
          },
        );

        expect(shipped(result).executionPlan).toEqual([
          { instanceId: 'calendar-main', action: 'showWeek' },
          {
            instanceId: 'tasks-main',
            action: 'checkTask',
            paramsJson: JSON.stringify({ title: 'Buy milk' }),
          },
        ]);
      });
    });

    test('defers when a Variant an earlier step leaves would not fit, even if the final one does', async () => {
      const request = makeRequest('open Monday, then go back to the list', {
        tree: ['V:1,1', 'ID:journal-main', 'ID:tasks-main'],
      });
      const deferral = await expectDeferral(
        request,
        'layout_no_longer_fits',
        2,
        (payload, call) => {
          if (call === 0) {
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
              nouls: { more_steps: 0.9 },
            };
          }
          return {
            choices: {
              action: optionContaining(
                payload,
                'action',
                'journal-main, currently entry: backToList.',
              ),
            },
          };
        },
      );
      expect(deferral.detail).toEqual({
        instanceId: 'journal-main',
        variant: 'entry',
      });
    });

    test('re-checks the layout with the final Variants', async () => {
      const request = makeRequest('add a task buy milk, then open Monday', {
        tree: ['V:1,1', 'ID:journal-main', 'ID:tasks-main'],
      });
      const deferral = await expectDeferral(
        request,
        'layout_no_longer_fits',
        2,
        (payload, call) => {
          if (call === 0)
            return {
              choices: pickAddTask(payload, '"buy milk"'),
              nouls: { more_steps: 0.9 },
            };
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
        },
      );
      expect(deferral.detail).toEqual({
        instanceId: 'journal-main',
        variant: 'entry',
      });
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

  describe('cancellation', () => {
    test('a pre-aborted signal returns a CancellationError before any guard, with no call', async () => {
      const controller = new AbortController();
      controller.abort(new Error('user left'));
      const { result, calls } = await plan(
        makeRequest('add a task', { layoutMode: 'grid' }),
        () => ({ choices: {} }),
        { signal: controller.signal },
      );

      expect(calls).toHaveLength(0);
      expect(isErr(result) && result.error._tag).toBe('CancellationError');
    });

    test.each([
      ['answers', 'ok'],
      ['defers option_cap', 'option_cap'],
    ] as const)(
      'an abort while the ask settles wins when the ask %s',
      async (_label, settle) => {
        const controller = new AbortController();
        const { ask: inner } = scriptedAsk(
          (payload) => ({ choices: pickAddTask(payload, '"buy milk"') }),
          { timeoutMs: 5000 },
        );
        const ask: Ask = async (source, evaluation, ctx) => {
          const reply = await inner(source, evaluation, {
            ...ctx,
            signal: undefined,
          });
          controller.abort(new Error('user left'));
          if (settle === 'ok') return reply;
          return err(deferred({ source, code: 'option_cap' }));
        };
        const result = await runPlanner(
          buildJevKeepLayoutPlanner({ ask }),
          makeRequest('add a task buy milk'),
          controller.signal,
        );

        expect(isErr(result) && result.error._tag).toBe('CancellationError');
      },
    );

    test('an abort stops waiting on an ask that never settles', async () => {
      const controller = new AbortController();
      const ask: Ask = () => {
        queueMicrotask(() => controller.abort(new Error('user left')));
        return new Promise(() => {});
      };
      const started = performance.now();
      const result = await runPlanner(
        buildJevKeepLayoutPlanner({ ask }, { timeoutMs: 4000 }),
        makeRequest('add a task buy milk'),
        controller.signal,
      );

      expect(isErr(result) && result.error._tag).toBe('CancellationError');
      expect(performance.now() - started).toBeLessThan(1000);
    });
  });

  test.each(['screen', 'more_steps'])(
    'decision_error when a custom ask leaves out the %s answer',
    async (omitted) => {
      const { ask: inner } = scriptedAsk((payload) => ({
        choices: pickAddTask(payload, '"buy milk"'),
      }));
      const ask: Ask = async (source, evaluation, ctx) => {
        const reply = await inner(source, evaluation, ctx);
        if (isErr(reply)) return reply;
        const { [omitted]: _left, ...answers } = reply.value.answers;
        return ok({ ...reply.value, answers });
      };
      const result = await runPlanner(
        buildJevKeepLayoutPlanner({ ask }),
        makeRequest('add a task buy milk'),
      );

      const deferral = deferralFrom(result);
      expect(deferral.code).toBe('decision_error');
      expect(deferral.detail).toEqual({ missing: omitted });
    },
  );

  test('offers Actions on a visible Instance the layout declares beyond the runtime list', async () => {
    const base = makeRequest('add a task buy milk');
    if (base.layout.type !== 'tiling') throw new Error('expected tiling');
    const request = {
      ...base,
      layout: {
        ...base.layout,
        tree: [
          'V:1,1,1,1',
          'ID:calendar-main',
          'ID:weather-main',
          'ID:tasks-main',
          'ID:tasks-extra',
        ],
        instances: [
          ...base.layout.instances,
          { instanceId: 'tasks-extra', vesselId: 'tasks', variant: 'list' },
        ],
      },
    } as ChartRequest;
    const { result } = await plan(request, (payload) => {
      const action = optionContaining(
        payload,
        'action',
        'tasks-extra, currently list: addTask.',
      );
      return {
        choices: {
          action,
          [`${action}/title`]: optionContaining(
            payload,
            `${action}/title`,
            '"buy milk"',
          ),
          [`${action}/urgent`]: 'omit',
        },
      };
    });

    expect(shipped(result).executionPlan).toEqual([
      {
        instanceId: 'tasks-extra',
        action: 'addTask',
        paramsJson: JSON.stringify({ title: 'buy milk' }),
      },
    ]);
  });

  test('checks the fit against Instances the layout declares beyond the runtime list', async () => {
    const base = makeRequest('add a task buy milk');
    if (base.layout.type !== 'tiling') throw new Error('expected tiling');
    const request = {
      ...base,
      layout: {
        ...base.layout,
        tree: [
          'V:1,1,1,1',
          'ID:calendar-main',
          'ID:weather-main',
          'ID:tasks-main',
          'ID:calendar-extra',
        ],
        instances: [
          ...base.layout.instances,
          {
            instanceId: 'calendar-extra',
            vesselId: 'calendar',
            variant: 'month',
          },
        ],
      },
    } as ChartRequest;
    const { result } = await plan(request, (payload) => ({
      choices: pickAddTask(payload, '"buy milk"'),
    }));

    expect(shipped(result).executionPlan).toEqual([
      {
        instanceId: 'tasks-main',
        action: 'addTask',
        paramsJson: JSON.stringify({ title: 'buy milk' }),
      },
    ]);
  });

  describe('object referents', () => {
    const filtered = vessels.map((vessel) =>
      vessel.id === 'tasks' ? withFilterAction(vessel) : vessel,
    );
    const FILTER_OPTION = 'tasks-main, currently list: applyFilter.';

    test('bind regardless of key order, with no parameter question', async () => {
      const request = makeRequest(
        [
          {
            type: 'user_intent',
            intent: 'apply that filter',
            referents: { filter: { country: 'FR', city: 'Paris' } },
          },
        ] as UpdateReason[],
        { vessels: filtered },
      );
      const { result, calls } = await plan(request, (payload) => ({
        choices: { action: optionContaining(payload, 'action', FILTER_OPTION) },
      }));

      const action = optionContaining(
        calls[0] as Payload,
        'action',
        FILTER_OPTION,
      );
      expect(Object.keys(calls[0]?.questions ?? {})).not.toContain(
        `${action}/filter`,
      );
      expect(shipped(result).executionPlan[0]?.paramsJson).toBe(
        JSON.stringify({ filter: { country: 'FR', city: 'Paris' } }),
      );
    });

    test('do not bind a different object', async () => {
      const request = makeRequest(
        [
          {
            type: 'user_intent',
            intent: 'apply that filter',
            referents: { filter: { country: 'DE', city: 'Paris' } },
          },
        ] as UpdateReason[],
        { vessels: filtered },
      );
      const { calls } = await plan(request, (payload) => ({
        choices: { action: optionContaining(payload, 'action', FILTER_OPTION) },
      }));

      const action = optionContaining(
        calls[0] as Payload,
        'action',
        FILTER_OPTION,
      );
      expect(Object.keys(calls[0]?.questions ?? {})).toContain(
        `${action}/filter`,
      );
    });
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

    test('a continued plan ships both Actions on the unchanged layout without the fallback', async () => {
      const request = makeRequest([
        {
          type: 'user_intent',
          intent: 'show the week, then add standup at 9:00',
          referents: { title: 'Standup', time: '9:00' },
        },
      ] as UpdateReason[]);
      const { result, fallbackInputs } = await engineRun(
        request,
        (payload, call) =>
          call === 0
            ? {
                choices: {
                  action: optionContaining(
                    payload,
                    'action',
                    'calendar-main, currently month: showWeek.',
                  ),
                },
                nouls: { more_steps: 0.9 },
              }
            : {
                choices: {
                  action: optionContaining(
                    payload,
                    'action',
                    'calendar-main, currently week: addEvent.',
                  ),
                },
              },
      );

      expect(fallbackInputs).toHaveLength(0);
      const response = engineResponse(result);
      expect(response.executionPlan).toEqual([
        { instanceId: 'calendar-main', action: 'showWeek' },
        {
          instanceId: 'calendar-main',
          action: 'addEvent',
          params: { title: 'Standup', time: '9:00' },
        },
      ]);
      const calendar = response.layout?.instances?.find(
        (instance) => instance.instanceId === 'calendar-main',
      );
      expect(calendar?.variant).toBe('month');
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

async function runPlanner(
  planner: Stage<PlanningInput, PlannerOutput>,
  request: ChartRequest,
  signal?: AbortSignal,
) {
  const input = makeInput(request);
  return planner(input, makeContext(input, { ...(signal && { signal }) }));
}

function typesafeOptions(overrides: { readonly timeoutMs?: number } = {}) {
  return {
    apiKey: 'typesafe-test-key',
    model: TEST_MODEL,
    fetch: scriptedFetch(() => 'hang').fetch,
    ...overrides,
  };
}

async function timedOutTurn(
  options: Parameters<typeof jevKeepLayoutPlanner>[0],
) {
  const { logger, entries } = spyLogger();
  const planner = jevKeepLayoutPlanner(options);
  const input = makeInput(makeRequest('add a task buy milk'));
  const result = await planner(input, makeContext(input, { logger }));
  for (let waited = 0; waited < 50; waited += 1) {
    if (entries.some((entry) => entry.msg === 'jev.call')) break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return { deferral: deferralFrom(result), entries };
}

function providerFailureDetail(
  entries: readonly { readonly msg: string; readonly data?: unknown }[],
): unknown {
  const failure = entries.find((entry) => entry.msg === 'jev.provider_failure');
  return (failure?.data as { detail?: unknown } | undefined)?.detail;
}

function withCounts(counts: {
  readonly skippedActions: number;
  readonly droppedLayoutEntries: number;
}): NonNullable<PlanOptions['validate']> {
  return (candidate) => {
    const report = acceptAll(candidate as never);
    if (!isOk(report)) return report;
    return ok({
      ...report.value,
      diagnostics: {
        ...report.value.diagnostics,
        counts: { ...report.value.diagnostics.counts, ...counts },
      },
    } as never);
  };
}

function withFilterAction(vessel: Vessel): Vessel {
  return {
    ...vessel,
    variants: Object.fromEntries(
      Object.entries(vessel.variants).map(([name, variant]) => [
        name,
        {
          ...variant,
          actions: [
            ...variant.actions,
            {
              name: 'applyFilter',
              description: 'Filter the tasks by place',
              parameters: [
                {
                  name: 'filter',
                  type: 'object',
                  description: 'The place filter',
                  enum: [{ city: 'Paris', country: 'FR' }],
                },
              ],
            },
          ],
        },
      ]),
    ),
  } as Vessel;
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
    readonly layout?: {
      readonly instances?: readonly {
        readonly instanceId: string;
        readonly variant?: string;
      }[];
    };
  };
}
