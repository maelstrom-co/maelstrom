import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createEngine } from '@maelstrom-co/engine';
import {
  InstanceId,
  ok,
  SessionId,
  TilingResponseSchema,
} from '@maelstrom-co/protocol';
import { fakeText } from '@tanstack/ai/testing';
import { z } from 'zod';

import { nativeWorkspaceAuthority } from '../src/server/native-workspace-authority';
import {
  create,
  content,
  receipt,
  review,
  screenCall,
  previousResult,
  openWorkspace,
  native,
  utterance,
  planner,
} from './native-workspace-driver';

test('native authority cannot open using another session or an unrelated principal', async () => {
  const workspace = openWorkspace();
  try {
    await workspace.open();
    const user = workspace.principal();
    const engine = createEngine({
      planner,
      agent: {
        model: fakeText(),
        screenChangeAuthority: nativeWorkspaceAuthority(user),
      },
    });
    expect(() =>
      engine.openConnection({ sessionId: workspace.sessionId, user: {} }),
    ).toThrow('authorization required');
    expect(() =>
      engine.openConnection({ sessionId: SessionId(), user }),
    ).toThrow('authorization required');
    expect(workspace.storage.load()).toEqual({
      records: workspace.seeded,
      plans: [],
    });
  } finally {
    workspace.db.close();
  }
});

test('editing diagnostic Actions cannot change the authorized indices or wire plan', async () => {
  const store = openWorkspace();
  const model = fakeText();
  let result: ReturnType<typeof previousResult> | undefined;
  model.setResponses([
    {
      toolCalls: [
        screenCall('create', 'Create Trip notes for 2026-11-09', create),
      ],
    },
    ({ request }) => {
      result = previousResult(request, 'create');
      return { text: 'Trip notes saved.' };
    },
  ]);
  const run = native(store, await store.open(), model);
  const report = z.custom<{ response: { executionPlan: unknown[] } }>(
    (value) =>
      typeof value === 'object' &&
      value !== null &&
      'response' in value &&
      typeof value.response === 'object' &&
      value.response !== null &&
      'executionPlan' in value.response &&
      Array.isArray(value.response.executionPlan),
  );
  const observed: number[] = [];
  const detach = run.engine.observeDiagnostics?.((event, readContent) => {
    if (event.kind !== 'engine.agent.ui_change.emitted') return;
    const { executionPlan } = report.parse(readContent?.()).response;
    executionPlan.unshift({ instanceId: 'journal-main', action: 'backToList' });
    observed.push(report.parse(readContent?.()).response.executionPlan.length);
  });
  try {
    await run.orchestrator.connect();
    const finished = run.submit('text', 'Create Trip notes for 2026-11-09');
    await waitFor(() => run.changes().length === 1);
    const [change] = run.changes();
    expect(change.response.executionPlan).toEqual(
      store.storage.load().plans[0].response.executionPlan,
    );
    expect(observed).toEqual([1]);
    expect(await finished).toMatchObject({ status: 'finished' });
    const saved = store.storage.load();
    expect(run.operations).toEqual([
      { requestId: change.response.requestId, index: 0 },
    ]);
    expect(result).toEqual({
      status: 'applied',
      changeId: change.changeId,
      applicationEvidence: {
        recordId: saved.records.journal[0].id,
        version: 1,
      },
    });
    expect(saved.records.revision).toBe(9);
  } finally {
    detach?.();
    await run.close();
    store.db.close();
  }
});

test.each(['text', 'voice'] as const)(
  'native %s uses the committed Journal ID and version from the first model tool result',
  async (source) => {
    const store = openWorkspace();
    const model = fakeText();
    let created: ReturnType<typeof previousResult> | undefined;
    let appended: ReturnType<typeof previousResult> | undefined;
    model.setResponses([
      {
        toolCalls: [
          screenCall('create', 'Create Trip notes for 2026-11-09', create),
        ],
      },
      ({ request }) => {
        created = previousResult(request, 'create');
        const evidence = receipt.parse(created.applicationEvidence);
        return {
          toolCalls: [
            screenCall(
              'append',
              `Append "${content}" to ${evidence.recordId} at version ${evidence.version}`,
              {
                kind: 'journal.append',
                target: { id: evidence.recordId, version: evidence.version },
                text: content,
              },
            ),
          ],
        };
      },
      ({ request }) => {
        appended = previousResult(request, 'append');
        return { text: 'Trip notes updated.' };
      },
    ]);
    const allowOperation = Promise.withResolvers<void>();
    const run = native(store, await store.open(), model, {
      holdAck: true,
      beforeOperation: async () => {
        await allowOperation.promise;
        return undefined;
      },
    });
    try {
      await run.orchestrator.connect();
      const finished = run.submit(source);
      await run.operationStarted;
      expect(model.state.callCount).toBe(1);
      expect(store.storage.load().records).toEqual(store.seeded);
      allowOperation.resolve();
      const ack = await run.acknowledged;
      expect(model.state.callCount).toBe(1);
      expect(store.storage.load().records.revision).toBe(9);
      await run.releaseAck(ack);
      // The second acknowledgment has the same transport behavior as the first.
      await waitFor(
        () =>
          run.inputs.filter(({ type }) => type === 'ui_applied').length === 2,
      );
      const [first, second] = run.changes();
      const secondAck = run.inputs.find(
        (input) =>
          input.type === 'ui_applied' && input.changeId === second.changeId,
      );
      if (secondAck?.type !== 'ui_applied')
        throw new Error('Missing second acknowledgment.');
      expect(model.state.callCount).toBe(2);
      await run.releaseAck(secondAck);
      expect(await finished).toMatchObject({ status: 'finished' });
      expect(run.events).toContainEqual(
        expect.objectContaining({
          type: 'finished',
          ok: true,
          reply: 'Trip notes updated.',
        }),
      );
      expect(run.inputs.filter(({ type }) => type === 'utterance')).toEqual([
        expect.objectContaining({ source, text: utterance }),
      ]);
      expect(run.operations).toEqual([
        { requestId: first.response.requestId, index: 0 },
        { requestId: second.response.requestId, index: 0 },
      ]);
      const saved = store.storage.load();
      const [entry, distractor] = saved.records.journal;
      expect(created).toEqual({
        status: 'applied',
        changeId: first.changeId,
        applicationEvidence: { recordId: entry.id, version: 1 },
      });
      expect(appended).toEqual({
        status: 'applied',
        changeId: second.changeId,
        applicationEvidence: { recordId: entry.id, version: 2 },
      });
      expect(entry).toMatchObject({
        title: create.title,
        date: create.date,
        version: 2,
        content,
      });
      expect(distractor).toEqual(store.distractor);
      expect(saved.records.revision).toBe(10);
      expect(saved.plans.map((plan) => plan.native?.confirmed)).toEqual([
        true,
        true,
      ]);
      expect(run.state.snapshot().entryId).toBe(entry.id);
      expect(
        run.orchestrator.commandProcessor.store.state.instances.get(
          InstanceId('journal-main'),
        ),
      ).toMatchObject({ vesselId: 'journal', variant: 'entry' });
    } finally {
      allowOperation.resolve();
      await run.close();
      store.db.close();
    }
  },
);

test('native view and already-visible view require no receipt or record operation', async () => {
  const store = openWorkspace();
  const model = fakeText();
  const results: ReturnType<typeof previousResult>[] = [];
  model.setResponses([
    { toolCalls: [screenCall('view', 'Show my Journal', null)] },
    ({ request }) => {
      results.push(previousResult(request, 'view'));
      return { toolCalls: [screenCall('same', 'Show my Journal', null)] };
    },
    ({ request }) => {
      results.push(previousResult(request, 'same'));
      return { text: 'Here is the Journal.' };
    },
  ]);
  const run = native(store, await store.open(), model);
  try {
    await run.orchestrator.connect();
    expect(await run.submit('text', 'Show my Journal')).toMatchObject({
      status: 'finished',
    });
    const [view] = run.changes();
    expect(run.changes()).toHaveLength(1);
    expect(results).toEqual([
      { status: 'applied', changeId: view.changeId },
      { status: 'applied' },
    ]);
    expect(run.operations).toEqual([]);
    expect(store.storage.load()).toEqual({ records: store.seeded, plans: [] });
  } finally {
    await run.close();
    store.db.close();
  }
});

test.each([
  'no Action',
  'view instead of write',
  'missing declaration',
  'malformed declaration',
  'unexpected mutation',
  'changed title',
  'planner rewrote original referents',
  'changed target',
  'changed version',
  'stale target',
  'extra mutation',
  'planner failed the write',
  'planner asked about the write',
  'ambiguous batch',
  'planned write with a sibling question and no change',
] as const)(
  'native authority refuses %s before execution and allows an independent write',
  async (fault) => {
    const store = openWorkspace();
    const model = fakeText();
    const target = {
      id: store.distractor.id,
      version: store.distractor.version,
    };
    const append = { kind: 'journal.append', target, text: content } as const;
    const stale = { ...append, target: { ...target, version: 2 } };
    const [declared, planned] = (
      {
        'no Action': [create, null],
        'view instead of write': [create, null],
        'missing declaration': [undefined, create],
        'malformed declaration': [{ ...create, extra: true }, create],
        'unexpected mutation': [null, create],
        'changed title': [create, { ...create, title: 'Changed by planner' }],
        'planner rewrote original referents': [
          create,
          { ...create, title: 'Changed in place' },
        ],
        'changed target': [
          { ...append, target: { ...target, id: 'different-journal' } },
          append,
        ],
        'changed version': [stale, append],
        'stale target': [stale, stale],
        'extra mutation': [create, create],
        'planner failed the write': [create, create],
        'planner asked about the write': [create, create],
        'ambiguous batch': [create, create],
        'planned write with a sibling question and no change': [create, null],
      } as const
    )[fault];
    const failGoal = 'Create the requested Journal entry';
    const calls = [screenCall('refused', failGoal, declared)];
    const asksSibling =
      fault === 'planned write with a sibling question and no change';
    if (fault === 'ambiguous batch' || asksSibling)
      calls.push(screenCall('also', 'Show my Journal', null));
    const results: {
      call: string;
      result: ReturnType<typeof previousResult>;
    }[] = [];
    model.setResponses([
      { toolCalls: calls },
      ({ request }) => {
        for (const { id } of calls)
          results.push({ call: id, result: previousResult(request, id) });
        return { text: 'The first change did not run.' };
      },
      {
        toolCalls: [
          screenCall('allowed', 'Create a separate Journal entry', create),
        ],
      },
      ({ request }) => {
        results.push({
          call: 'allowed',
          result: previousResult(request, 'allowed'),
        });
        return { text: 'The separate entry is saved.' };
      },
    ]);
    const run = native(store, await store.open(), model, {
      planner: async (input, context) => {
        const reason = input.request.context.updateReasons[0];
        if (reason?.type !== 'user_intent' || reason.intent !== failGoal)
          return planner(input, context);
        if (asksSibling)
          return ok({
            type: 'needs_clarification',
            question: 'Which Journal?',
            verdicts: [
              { id: 'r1', status: 'planned' },
              {
                id: 'r2',
                status: 'needs_clarification',
                question: 'Which Journal?',
              },
            ],
          });
        if (fault === 'planner rewrote original referents') {
          const definition = reason.referents?.expectedMutation;
          if (!definition || typeof definition !== 'object')
            throw new Error(
              'Expected the declared command in the Planner request.',
            );
          Object.assign(definition, planned);
          return planner(input, context);
        }
        const result = await planner(
          {
            ...input,
            request: {
              ...input.request,
              context: {
                ...input.request.context,
                updateReasons: [
                  {
                    ...reason,
                    intent:
                      fault === 'view instead of write'
                        ? 'Show my Journal'
                        : reason.intent,
                    referents: { expectedMutation: planned },
                  },
                ],
              },
            },
          },
          context,
        );
        if (!result.ok || result.value.type !== 'plan') return result;
        const plan = result.value;
        switch (fault) {
          case 'extra mutation':
            return ok({
              ...plan,
              executionPlan: [...plan.executionPlan, ...plan.executionPlan],
            });
          case 'planner failed the write':
            return ok({ ...plan, verdicts: [{ id: 'r1', status: 'failed' }] });
          case 'planner asked about the write':
            return ok({
              type: 'needs_clarification',
              question: 'Which date?',
              layout: TilingResponseSchema.parse(plan).layout,
              executionPlan: [...plan.executionPlan],
            });
          default:
            return result;
        }
      },
    });
    try {
      await run.orchestrator.connect();
      expect(await run.submit('text', failGoal)).toMatchObject({
        status: 'finished',
      });
      expect(results).toHaveLength(calls.length);
      for (const { call, result } of results) {
        expect(result).toMatchObject({
          status:
            fault === 'planner asked about the write' ||
            (asksSibling && call === 'also')
              ? 'needs_clarification'
              : 'failed',
        });
        expect(result).not.toHaveProperty('applicationEvidence');
        expect(result).not.toHaveProperty('changeId');
      }
      if (asksSibling)
        expect(results[1].result.question).toBe('Which Journal?');
      expect(run.changes()).toEqual([]);
      expect(run.operations).toEqual([]);
      expect(store.storage.load()).toEqual({
        records: store.seeded,
        plans: [],
      });
      expect(
        await run.submit('text', 'Create a separate Journal entry'),
      ).toMatchObject({ status: 'finished' });
      expect(results.at(-1)).toMatchObject({
        call: 'allowed',
        result: { status: 'applied', applicationEvidence: { version: 1 } },
      });
      expect(run.operations).toHaveLength(1);
      expect(store.storage.load().records.revision).toBe(9);
    } finally {
      await run.close();
      store.db.close();
    }
  },
);

test('a refused acknowledgment after workspace retirement cannot contradict a committed write', async () => {
  const store = openWorkspace();
  const model = fakeText();
  let result: ReturnType<typeof previousResult> | undefined;
  model.setResponses([
    {
      toolCalls: [
        screenCall('create', 'Create Trip notes for 2026-11-09', create),
      ],
    },
    ({ request }) => {
      result = previousResult(request, 'create');
      return { text: 'Inspect the records before continuing.' };
    },
  ]);
  const run = native(store, await store.open(), model, { holdAck: true });
  try {
    await run.orchestrator.connect();
    const finished = run.submit('text');
    const ack = await run.acknowledged;
    const saved = store.storage.load();
    expect(ack.status).toBe('applied');
    expect(saved.records.revision).toBe(9);
    expect(saved.plans[0].receipt?.recordId).toBe(saved.records.journal[0].id);
    expect((await store.post('/api/workspace/stop')).ok).toBe(true);
    await run.releaseAck({ ...ack, status: 'failed', actionOutcomes: [] });
    expect(await finished).toMatchObject({ status: 'finished' });
    expect(result).toEqual({ status: 'unknown', changeId: ack.changeId });
    await run.releaseAck(ack);
    expect(run.events.at(-1)).toMatchObject({
      type: 'error',
      code: 'unknown_change',
    });
    expect(run.operations).toHaveLength(1);
    expect(store.storage.load()).toEqual(saved);
  } finally {
    await run.close();
    store.db.close();
  }
});

test.each(['missing', 'mismatched', 'drop after commit'] as const)(
  'native %s acknowledgment evidence never reaches the dependent call',
  async (fault) => {
    const directory =
      fault === 'drop after commit'
        ? await mkdtemp(join(tmpdir(), 'native-ack-'))
        : undefined;
    const store = openWorkspace(
      directory && join(directory, 'workspace.sqlite'),
    );
    const model = fakeText();
    const results: ReturnType<typeof previousResult>[] = [];
    const forged = { recordId: 'forged-record', version: 79 };
    model.setResponses([
      {
        toolCalls: [
          screenCall('create', 'Create Trip notes for 2026-11-09', create),
        ],
      },
      ({ request }) => {
        results.push(previousResult(request, 'create'));
        expect(JSON.stringify(request.messages)).not.toContain(forged.recordId);
        return { text: 'Inspect the records before continuing.' };
      },
      // An attempted replacement write on the same binding must also be refused.
      {
        toolCalls: [
          screenCall('replace', 'Create a replacement Journal entry', {
            ...create,
            title: 'Replacement',
          }),
        ],
      },
      ({ request }) => {
        results.push(previousResult(request, 'replace'));
        return { text: 'The workspace needs reconciliation.' };
      },
    ]);
    const run = native(store, await store.open(), model, {
      holdAck: true,
      beforeOperation: async () =>
        fault === 'missing'
          ? Response.json({ records: store.seeded, recordId: forged.recordId })
          : undefined,
    });
    try {
      await run.orchestrator.connect();
      const originalBinding = store.bindingId;
      const finished = run.submit('text');
      const ack = await run.acknowledged;
      const [change] = run.changes();
      expect(ack.status).toBe('applied');
      expect(model.state.callCount).toBe(1);
      if (fault === 'mismatched') {
        const [plan] = store.storage.load().plans;
        if (!plan.receipt)
          throw new Error('Expected persisted receipt before fault.');
        store.storage.commit({
          ...plan,
          receipt: { ...plan.receipt, recordId: forged.recordId },
        });
      }
      if (fault === 'drop after commit') {
        expect(store.storage.load().records.revision).toBe(9);
        run.expireAck();
      } else {
        await run.releaseAck({ ...ack, ...{ applicationEvidence: forged } });
      }
      expect(await finished).toMatchObject({ status: 'finished' });
      expect(results).toEqual([
        { status: 'unknown', changeId: change.changeId },
      ]);
      expect(await run.submit('text', 'Try a new write')).toMatchObject({
        status: 'finished',
      });
      expect(results[1]).toEqual({ status: 'failed' });
      expect(run.changes()).toHaveLength(1);
      expect(run.operations).toHaveLength(1);
      expect(store.storage.load().records.revision).toBe(
        fault === 'missing' ? 8 : 9,
      );
      if (fault !== 'drop after commit') return;

      await run.releaseAck(ack);
      expect(run.events.at(-1)).toMatchObject({
        type: 'error',
        code: 'unknown_change',
      });
      await run.close();
      const beforeRestart = store.storage.load();
      store.restart();
      expect(store.storage.load()).toEqual(beforeRestart);
      const inspected = review.parse(
        await (await store.post('/api/workspace/bootstrap')).json(),
      );
      const [committed] = inspected.records.journal;
      expect(inspected.operations).toEqual([
        {
          requestId: change.response.requestId,
          status: 'committed-unconfirmed',
          recordId: committed.id,
        },
      ]);
      expect(
        (await store.post('/api/workspace/operations', run.operations[0]))
          .status,
      ).toBe(409);
      const reconciled = await store.open(true);
      expect(reconciled).toEqual(beforeRestart.records);
      const stale = await store.post(
        '/api/workspace/operations',
        run.operations[0],
        {
          'x-workspace-binding': originalBinding,
        },
      );
      expect(stale.status).toBe(409);

      const nextModel = fakeText();
      nextModel.setResponses([
        {
          toolCalls: [
            screenCall(
              'fresh',
              'Create a new Journal entry after reconciliation',
              { ...create, title: 'Fresh' },
            ),
          ],
        },
        ({ request }) => {
          expect(previousResult(request, 'fresh')).toMatchObject({
            status: 'applied',
            applicationEvidence: { version: 1 },
          });
          return { text: 'The new entry is saved.' };
        },
      ]);
      const next = native(store, reconciled, nextModel, { holdAck: true });
      try {
        await next.orchestrator.connect();
        const nextResult = next.submit(
          'text',
          'Create a new entry named Fresh',
        );
        const nextAck = await next.acknowledged;
        expect(nextAck.changeId).not.toBe(ack.changeId);
        await next.releaseAck(ack);
        expect(next.events.at(-1)).toMatchObject({
          type: 'error',
          code: 'unknown_change',
        });
        const freshPlan = () =>
          store.storage
            .load()
            .plans.find(({ native }) => native?.changeId === nextAck.changeId);
        expect(freshPlan()?.native).toMatchObject({
          changeId: nextAck.changeId,
        });
        expect(freshPlan()?.native?.confirmed).toBeUndefined();
        expect(nextModel.state.callCount).toBe(1);
        await next.releaseAck(nextAck);
        expect(await nextResult).toMatchObject({ status: 'finished' });
        expect(freshPlan()?.native?.confirmed).toBe(true);
        expect(next.events.at(-1)).toMatchObject({
          type: 'finished',
          ok: true,
        });
        const records = store.storage.load().records;
        expect(records.revision).toBe(10);
        expect(records.journal).toEqual([
          expect.objectContaining({ title: 'Fresh', version: 1 }),
          committed,
          store.distractor,
        ]);
      } finally {
        await next.close();
      }
    } finally {
      await run.close();
      store.db.close();
      if (directory) await rm(directory, { recursive: true, force: true });
    }
  },
);

async function waitFor(predicate: () => boolean) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (predicate()) return;
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
  }
  throw new Error('Native transport did not settle.');
}
