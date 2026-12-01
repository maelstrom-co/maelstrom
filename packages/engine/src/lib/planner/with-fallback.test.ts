import { describe, expect, test } from 'bun:test';

import type { NeedsClarification } from '@maelstrom-co/protocol';
import { err, isErr, isOk, ok } from '@maelstrom-co/protocol';

import {
  buildGridResponse,
  makeGridRequest,
} from '../__test-helpers__/fixtures.js';
import {
  makePlanningInput,
  makeStageContext,
  spyLogger,
} from '../__test-helpers__/stage-context.js';
import type { EngineError } from '../errors.js';
import {
  cancellationError,
  parseError,
  providerError,
  validationError,
} from '../errors.js';
import type { PlannerOutput } from './candidate.js';
import type { Instrument, InstrumentAttributes } from './instrument.js';
import { named } from './instrument.js';
import type {
  Planner,
  PlanningInput,
  Stage,
  StageContext,
  StageError,
} from './stage.js';
import { deferred } from './stage.js';
import { withFallback } from './with-fallback.js';

const primaryCandidate = buildGridResponse({ userMessage: 'from primary' });
const fallbackCandidate = buildGridResponse({ userMessage: 'from fallback' });

function recordingPlanner(
  outcome: 'candidate' | StageError,
  candidate = fallbackCandidate,
): {
  planner: Planner;
  calls: Array<{ input: PlanningInput; ctx: StageContext }>;
} {
  const calls: Array<{ input: PlanningInput; ctx: StageContext }> = [];
  const planner: Planner = async (input, ctx) => {
    calls.push({ input, ctx });
    return outcome === 'candidate' ? ok(candidate) : err(outcome);
  };
  return { planner, calls };
}

describe('withFallback', () => {
  test('a candidate from the primary ships and the fallback never runs', async () => {
    const primary = recordingPlanner('candidate', primaryCandidate);
    const fallback = recordingPlanner('candidate');

    const result = await withFallback(primary.planner, fallback.planner)(
      makePlanningInput(),
      makeStageContext(),
    );

    expect(isOk(result) && result.value).toBe(primaryCandidate);
    expect(fallback.calls).toHaveLength(0);
  });

  test.each([
    ['ProviderError', providerError('upstream', new Error('boom'))],
    ['ParseError', parseError('bad json', '{')],
    ['CancellationError', cancellationError('cancel', 'user')],
    ['ValidationError', validationError('bad', 'prompt')],
  ] as Array<[string, EngineError]>)(
    '%s from the primary is returned without running the fallback',
    async (_, failure) => {
      const primary = recordingPlanner(failure);
      const fallback = recordingPlanner('candidate');

      const result = await withFallback(primary.planner, fallback.planner)(
        makePlanningInput(),
        makeStageContext(),
      );

      expect(isErr(result) && result.error).toBe(failure);
      expect(fallback.calls).toHaveLength(0);
    },
  );

  test('a Deferred from the primary runs the fallback with the same input and context', async () => {
    const primary = recordingPlanner(deferred('scope unsupported'));
    const fallback = recordingPlanner('candidate');
    const { logger, entries } = spyLogger();
    const input = makePlanningInput();
    const ctx = makeStageContext({ origin: input, logger });

    const result = await withFallback(primary.planner, fallback.planner)(
      input,
      ctx,
    );

    expect(isOk(result) && result.value).toBe(fallbackCandidate);
    expect(fallback.calls).toHaveLength(1);
    expect(fallback.calls[0]?.input).toBe(input);
    expect(fallback.calls[0]?.ctx).toBe(ctx);
    expect(entries).toEqual([
      {
        level: 'info',
        msg: 'Planner stage deferred, running fallback',
        ctx: { messageId: input.messageId, reason: 'scope unsupported' },
      },
    ]);
  });

  test('a Deferred from the fallback propagates', async () => {
    const last = deferred('fallback also abstained');
    const result = await withFallback(
      recordingPlanner(deferred('first')).planner,
      recordingPlanner(last).planner,
    )(makePlanningInput(), makeStageContext());

    expect(isErr(result) && result.error).toBe(last);
  });

  test('nests: a chain of fallbacks tries each in order until one answers', async () => {
    const third = recordingPlanner('candidate');
    const result = await withFallback(
      recordingPlanner(deferred('a')).planner,
      withFallback(recordingPlanner(deferred('b')).planner, third.planner),
    )(makePlanningInput(), makeStageContext());

    expect(isOk(result) && result.value).toBe(fallbackCandidate);
    expect(third.calls).toHaveLength(1);
  });
});

describe('withFallback structured deferral reporting', () => {
  function eventSpy(): {
    instrument: Instrument;
    events: Array<{ name: string; attributes: InstrumentAttributes }>;
  } {
    const events: Array<{ name: string; attributes: InstrumentAttributes }> =
      [];
    return {
      events,
      instrument: {
        stage: (_name, stage) => stage,
        event: (name, attributes) => {
          events.push({ name, attributes });
        },
      },
    };
  }

  test('a named primary deferring without a source is reported under its name', async () => {
    const primary = recordingPlanner(deferred({ code: 'target_not_visible' }));
    const fallback = recordingPlanner('candidate');
    const { logger, entries } = spyLogger();
    const { instrument, events } = eventSpy();
    const input = makePlanningInput();
    const ctx = makeStageContext({ origin: input, logger, instrument });

    const result = await withFallback(
      named('light', primary.planner),
      fallback.planner,
    )(input, ctx);

    expect(isOk(result) && result.value).toBe(fallbackCandidate);
    expect(entries).toStrictEqual([
      {
        level: 'info',
        msg: 'Planner stage deferred, running fallback',
        ctx: {
          messageId: input.messageId,
          reason: 'target_not_visible',
          source: 'light',
          code: 'target_not_visible',
        },
      },
    ]);
    expect(events).toStrictEqual([
      {
        name: 'planner.deferred',
        attributes: {
          'maelstrom.request_id': input.messageId,
          'maelstrom.session_id': input.sessionId,
          'maelstrom.deferral.reason': 'target_not_visible',
          'maelstrom.deferral.source': 'light',
          'maelstrom.deferral.code': 'target_not_visible',
        },
      },
    ]);
  });

  test('an explicit source is never overwritten by the stage name', async () => {
    const primary = recordingPlanner(
      deferred({ source: 'jevSelect', code: 'scope_ambiguous' }),
    );
    const { logger, entries } = spyLogger();
    const { instrument, events } = eventSpy();

    await withFallback(
      named('light', primary.planner),
      recordingPlanner('candidate').planner,
    )(makePlanningInput(), makeStageContext({ logger, instrument }));

    expect(entries[0]?.ctx).toMatchObject({ source: 'jevSelect' });
    expect(events[0]?.attributes['maelstrom.deferral.source']).toBe(
      'jevSelect',
    );
  });

  test('a text deferral from an unnamed primary reports only its reason', async () => {
    const { instrument, events } = eventSpy();
    const input = makePlanningInput();

    await withFallback(
      recordingPlanner(deferred('scope unsupported')).planner,
      recordingPlanner('candidate').planner,
    )(input, makeStageContext({ origin: input, instrument }));

    expect(events).toStrictEqual([
      {
        name: 'planner.deferred',
        attributes: {
          'maelstrom.request_id': input.messageId,
          'maelstrom.session_id': input.sessionId,
          'maelstrom.deferral.reason': 'scope unsupported',
        },
      },
    ]);
  });

  test('chained fallbacks report each hand-off once', async () => {
    const { instrument, events } = eventSpy();

    await withFallback(
      named('first', recordingPlanner(deferred({ code: 'a' })).planner),
      withFallback(
        named('second', recordingPlanner(deferred({ code: 'b' })).planner),
        recordingPlanner('candidate').planner,
      ),
    )(makePlanningInput(), makeStageContext({ instrument }));

    expect(
      events.map((event) => [
        event.name,
        event.attributes['maelstrom.deferral.source'],
        event.attributes['maelstrom.deferral.code'],
      ]),
    ).toStrictEqual([
      ['planner.deferred', 'first', 'a'],
      ['planner.deferred', 'second', 'b'],
    ]);
  });

  test('a named fallback deferring without a source is attributed to its name', async () => {
    const { instrument, events } = eventSpy();

    const result = await withFallback(
      recordingPlanner(deferred({ code: 'a' })).planner,
      named('second', recordingPlanner(deferred({ code: 'b' })).planner),
    )(makePlanningInput(), makeStageContext({ instrument }));

    expect(isErr(result) && result.error).toMatchObject({
      _tag: 'Deferred',
      source: 'second',
      code: 'b',
    });
    expect(events).toHaveLength(1);
  });

  test('an explicit source from the fallback is never overwritten', async () => {
    const result = await withFallback(
      recordingPlanner(deferred({ code: 'a' })).planner,
      named(
        'second',
        recordingPlanner(deferred({ source: 'jevSelect', code: 'b' })).planner,
      ),
    )(makePlanningInput(), makeStageContext());

    expect(isErr(result) && result.error).toMatchObject({
      source: 'jevSelect',
    });
  });

  test('a left-nested chain reports the inner fallback under its name', async () => {
    const { instrument, events } = eventSpy();

    await withFallback(
      withFallback(
        named('first', recordingPlanner(deferred({ code: 'a' })).planner),
        named('second', recordingPlanner(deferred({ code: 'b' })).planner),
      ),
      recordingPlanner('candidate').planner,
    )(makePlanningInput(), makeStageContext({ instrument }));

    expect(
      events.map((event) => [
        event.name,
        event.attributes['maelstrom.deferral.source'],
        event.attributes['maelstrom.deferral.code'],
      ]),
    ).toStrictEqual([
      ['planner.deferred', 'first', 'a'],
      ['planner.deferred', 'second', 'b'],
    ]);
  });

  test.each([
    ['a candidate', 'candidate' as const],
    ['an EngineError', providerError('upstream', new Error('boom'))],
  ] as Array<[string, 'candidate' | StageError]>)(
    'no deferral event fires when the primary returns %s',
    async (_, outcome) => {
      const { instrument, events } = eventSpy();

      await withFallback(
        named('light', recordingPlanner(outcome, primaryCandidate).planner),
        recordingPlanner('candidate').planner,
      )(makePlanningInput(), makeStageContext({ instrument }));

      expect(events).toStrictEqual([]);
    },
  );

  test('the deferral detail is not flattened into the event', async () => {
    const { instrument, events } = eventSpy();

    await withFallback(
      recordingPlanner(
        deferred({ code: 'ambiguous_target', detail: { candidates: 2 } }),
      ).planner,
      recordingPlanner('candidate').planner,
    )(makePlanningInput(), makeStageContext({ instrument }));

    expect(Object.keys(events[0]?.attributes ?? {})).not.toContain(
      'maelstrom.deferral.detail',
    );
  });
});

describe('withFallback with skipReply and user_intent referents', () => {
  const skipReplyInput = (): PlanningInput => {
    const request = makeGridRequest();
    return makePlanningInput({
      ...request,
      skipReply: true,
      context: {
        ...request.context,
        updateReasons: [
          {
            type: 'user_intent',
            id: 'r1',
            intent: 'Show my latest order',
            referents: { latestOrderSku: 'A123', similarSkus: ['B456'] },
          },
        ],
      },
    });
  };

  const clarification: NeedsClarification = {
    type: 'needs_clarification',
    question: 'Which order do you mean?',
    options: ['The latest order'],
  };

  function recordingStage(outcome: PlannerOutput | StageError): {
    stage: Stage<PlanningInput, PlannerOutput>;
    inputs: PlanningInput[];
  } {
    const inputs: PlanningInput[] = [];
    const stage: Stage<PlanningInput, PlannerOutput> = async (input) => {
      inputs.push(input);
      return '_tag' in outcome ? err(outcome) : ok(outcome);
    };
    return { stage, inputs };
  }

  test('skipReply and user_intent referents reach the primary and the fallback unchanged', async () => {
    const primary = recordingStage(deferred('not mine'));
    const fallback = recordingStage(fallbackCandidate);
    const input = skipReplyInput();

    await withFallback(primary.stage, fallback.stage)(
      input,
      makeStageContext({ origin: input }),
    );

    expect(primary.inputs[0]).toBe(input);
    expect(fallback.inputs[0]).toBe(input);
    expect(fallback.inputs[0]?.request.skipReply).toBe(true);
    expect(fallback.inputs[0]?.request.context.updateReasons).toBe(
      input.request.context.updateReasons,
    );
  });

  test('a needs-clarification result from the primary comes back as the same object', async () => {
    const fallback = recordingStage(fallbackCandidate);

    const result = await withFallback(
      recordingStage(clarification).stage,
      fallback.stage,
    )(skipReplyInput(), makeStageContext());

    expect(isOk(result) && result.value).toBe(clarification);
    expect(fallback.inputs).toHaveLength(0);
  });

  test('a needs-clarification result from the fallback comes back as the same object', async () => {
    const result = await withFallback(
      recordingStage(deferred('not mine')).stage,
      recordingStage(clarification).stage,
    )(skipReplyInput(), makeStageContext());

    expect(isOk(result) && result.value).toBe(clarification);
  });

  test('a replyless candidate comes back as the same object', async () => {
    const { userMessage: _omitted, ...candidate } = buildGridResponse();

    const result = await withFallback(
      recordingStage(candidate).stage,
      recordingStage(fallbackCandidate).stage,
    )(skipReplyInput(), makeStageContext());

    expect(isOk(result) && result.value).toBe(candidate);
  });
});
