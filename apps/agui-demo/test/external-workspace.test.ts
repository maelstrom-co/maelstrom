import { Database } from 'bun:sqlite';
import { expect, spyOn, test } from 'bun:test';

import { InstanceId, VesselId } from '@maelstrom-co/protocol';
import { z } from 'zod';

import { RecordsSchema } from '../src/records';
import { fixture, lastResult, upstream } from './external-workspace-driver';

const bootstrap = z.object({ bindingId: z.string(), records: RecordsSchema });

test('fixture closes SQLite if ledger initialization fails before returning it', async () => {
  const error = new Error('Injected ledger schema failure.');
  const initialize = spyOn(Database.prototype, 'exec').mockImplementation(
    () => {
      throw error;
    },
  );
  const close = spyOn(Database.prototype, 'close');
  try {
    await expect(fixture('view')).rejects.toBe(error);
    expect(close).toHaveBeenCalledTimes(1);
  } finally {
    initialize.mockRestore();
    close.mockRestore();
  }
});

test('fixture setup preserves its failure and closes every acquired resource', async () => {
  const setupError = new Error('Fixture failed before connecting.');
  const cleanupError = new Error('Injected listener cleanup failure.');
  const closed: string[] = [];
  const log = spyOn(console, 'error').mockImplementation(() => {});
  try {
    await expect(
      fixture('view', {
        comparison: true,
        beforeConnect() {
          throw setupError;
        },
        afterClose(resource) {
          closed.push(resource);
          if (resource === 'listener') throw cleanupError;
        },
      }),
    ).rejects.toBe(setupError);
    expect(closed.sort()).toEqual([
      'actions',
      'agent',
      'ledger',
      'listener',
      'orchestrator',
      'runner',
      'state',
    ]);
    expect(log).toHaveBeenCalledWith(
      'External workspace fixture cleanup failed during setup.',
      expect.objectContaining({ errors: [cleanupError] }),
    );
  } finally {
    log.mockRestore();
  }
});

test('normal fixture teardown exposes cleanup errors and still releases the ledger', async () => {
  const cleanupError = new Error('Injected listener cleanup failure.');
  const closed: string[] = [];
  const f = await fixture('view', {
    comparison: true,
    afterClose(resource) {
      closed.push(resource);
      if (resource === 'listener') throw cleanupError;
    },
  });
  await expect(f.close()).rejects.toMatchObject({ errors: [cleanupError] });
  expect(closed).toContain('ledger');
});

test.each(['view', 'dependent'] as const)(
  'a separate AG-UI host controls standard %s continuation',
  async (scenario) => {
    const f = await fixture(scenario, {
      tamper(input) {
        if (scenario !== 'dependent') return;
        const message = input.messages.at(-1);
        if (message?.role !== 'tool')
          throw new Error('Expected a browser tool result.');
        message.content = JSON.stringify({
          ...lastResult(input),
          effect: 'write',
          evidence: { recordId: 'forged', version: 99 },
        });
      },
    });
    try {
      const result = await f.runner.run(
        scenario === 'view'
          ? 'Show Journal 旅'
          : 'Create Journal 旅 and append a note',
      );
      expect(result).toMatchObject({
        status: 'completed',
        message:
          scenario === 'view'
            ? 'The Journal is visible.'
            : 'The entry and its note are saved.',
      });
      expect(f.agent.received).toHaveLength(scenario === 'view' ? 2 : 3);
      expect(f.agent.received[1].parentRunId).toBe(f.agent.received[0].runId);
      expect(f.agent.received[1].messages.at(-2)).toMatchObject({
        role: 'assistant',
        id: `${f.agent.received[0].runId}:original`,
        toolCalls: [{ id: 'create', function: { name: 'apply_workspace' } }],
      });
      for (const [index, input] of f.agent.received.entries()) {
        if (!input.parentRunId) continue;
        expect(f.submitted[index].messages.at(-2)).toEqual(
          input.messages.at(-2),
        );
        expect(input.messages.at(-2)?.id).toBe(`${input.parentRunId}:original`);
      }
      const forwarded = JSON.stringify(f.agent.received);
      expect(forwarded).not.toMatch(
        /forged|demo[.:]|fixture-visitor-key|Existing entry/,
      );
      expect(
        f.agent.headerNames.every(
          (headers) =>
            JSON.stringify(headers) ===
            JSON.stringify(['accept', 'authorization', 'content-type']),
        ),
      ).toBe(true);
      expect(
        f.orchestrator.commandProcessor.store.state.instances.get(
          InstanceId('journal-main'),
        )?.vesselId,
      ).toBe(VesselId('journal'));
      const { records } = f.storage.load();
      if (scenario === 'dependent') {
        const [created, distractor] = records.journal;
        expect([
          lastResult(f.agent.received[1]),
          lastResult(f.agent.received[2]),
        ]).toMatchObject([
          {
            status: 'applied',
            effect: 'write',
            evidence: { recordId: created.id, version: 1 },
          },
          {
            status: 'applied',
            effect: 'write',
            evidence: { recordId: created.id, version: 2 },
          },
        ]);
        expect(created).toMatchObject({
          title: '旅',
          content: '旅',
          version: 2,
        });
        expect(distractor).toEqual(f.seeded.journal[0]);
        expect(records.revision).toBe(10);
        expect(f.operations).toHaveLength(2);
      } else {
        expect(records).toEqual(f.seeded);
        expect(f.operations).toEqual([]);
      }
      const replay = await f.post('/api/goal', f.submitted.at(-1));
      expect(replay.status).toBe(409);
      expect(f.storage.load().records).toEqual(records);
      expect(
        (
          await f.agent.post(
            new Request(upstream, {
              method: 'POST',
              body: JSON.stringify(f.submitted.at(-1)),
            }),
          )
        ).status,
      ).toBe(401);
    } finally {
      await f.close();
    }
  },
);

test.each(['refused', 'unknown', 'retry-unknown'] as const)(
  'the independent host receives one %s result without a receipt or a replay',
  async (scenario) => {
    const f = await fixture(scenario);
    try {
      const result = await f.runner.run('Create Journal 旅');
      expect(result.status).toBe(
        scenario === 'refused' ? 'incomplete' : 'unknown',
      );
      if (scenario === 'unknown')
        expect(result.message).toContain(
          'Inspect the entry before continuing.',
        );
      expect(f.agent.received).toHaveLength(2);
      expect(lastResult(f.agent.received[1])).toMatchObject({
        status: scenario === 'refused' ? 'failed' : 'unknown',
      });
      expect(lastResult(f.agent.received[1])).not.toHaveProperty('evidence');
      expect(f.operations).toHaveLength(scenario === 'refused' ? 0 : 1);
      const { records: saved, plans } = f.storage.load();
      expect(saved.revision).toBe(scenario === 'refused' ? 8 : 9);
      if (scenario !== 'refused') {
        // This fixture loses the response after the server accepted the ack.
        expect(plans).toHaveLength(1);
        expect(plans[0]).toMatchObject({
          settled: true,
          accepted: { application: { status: 'applied' } },
          receipt: { recordId: saved.journal[0].id },
        });
        expect(f.links.filter(({ kind }) => kind === 'applied')).toEqual([
          expect.objectContaining({
            id: plans[0].response.requestId,
            delivered: true,
            responded: true,
            completed: false,
          }),
        ]);
      }
      const fresh = bootstrap.parse(
        await (
          await f.post('/api/workspace/bootstrap', { reconcile: true })
        ).json(),
      );
      expect(
        (await f.post('/api/goal', f.submitted[1], undefined, fresh.bindingId))
          .status,
      ).toBe(409);
      expect(f.storage.load().records).toEqual(saved);
    } finally {
      await f.close();
    }
  },
);

test.each(['thread', 'parent', 'call', 'request', 'history'] as const)(
  'a swapped %s claim cannot reach the independent host',
  async (field) => {
    const f = await fixture('dependent', {
      tamper(input) {
        const tool = input.messages.at(-1);
        if (tool?.role !== 'tool') throw new Error('Expected a tool message.');
        if (field === 'thread') input.threadId = 'other-thread';
        if (field === 'parent') input.parentRunId = 'other-parent';
        if (field === 'call') tool.toolCallId = 'other-call';
        if (field === 'request')
          tool.content = JSON.stringify({
            ...lastResult(input),
            requestId: 'other-request',
          });
        if (field === 'history') {
          const assistant = input.messages.at(-2);
          if (assistant?.role !== 'assistant' || !assistant.toolCalls?.length)
            throw new Error('Missing call.');
          assistant.toolCalls[0].function.arguments =
            '{"intent":"Replacement write","expectedMutation":null}';
        }
      },
    });
    try {
      expect((await f.runner.run('Create Journal 旅')).status).toBe('unknown');
      expect(f.agent.received).toHaveLength(1);
      expect(f.operations).toHaveLength(1);
      expect(f.storage.load().records.revision).toBe(9);
    } finally {
      await f.close();
    }
  },
);

test.each([
  'bad-pending',
  'duplicate',
  'concurrent',
  'incomplete',
  'subagent',
  'oversized',
] as const)(
  'the relay rejects a %s stream before application',
  async (scenario) => {
    const f = await fixture(scenario);
    try {
      expect((await f.runner.run('Create Journal 旅')).status).toBe('unknown');
      expect(f.exchangeKinds).toEqual([]);
      expect(f.storage.load()).toEqual({ plans: [], records: f.seeded });
    } finally {
      await f.close();
    }
  },
);

test('a pending frontend call cannot execute before a terminal frame or after the binding retires', async () => {
  const f = await fixture('late');
  try {
    const goal = f.runner.run('Create Journal 旅');
    await f.agent.waiting;
    expect(f.exchangeKinds).toEqual([]);
    expect((await f.post('/api/workspace/stop', {})).ok).toBe(true);
    f.agent.release();
    expect((await goal).status).toBe('unknown');
    expect(f.exchangeKinds).toEqual([]);
    expect(f.storage.load()).toEqual({ plans: [], records: f.seeded });
  } finally {
    await f.close();
  }
});

test('a chart resize cannot claim a frontend write call', async () => {
  const f = await fixture('dependent', { substituteAutomaticRequest: true });
  try {
    expect((await f.runner.run('Create Journal 旅')).status).toBe('unknown');
    expect(f.exchangeKinds).toEqual(['plan']);
    expect(f.operations).toEqual([]);
    expect(f.storage.load()).toEqual({ plans: [], records: f.seeded });
  } finally {
    await f.close();
  }
});
