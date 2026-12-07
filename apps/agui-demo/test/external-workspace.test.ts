import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';

import type { RunAgentInput } from '@ag-ui/core';
import { RunAgentInputSchema } from '@ag-ui/core/schemas';
import {
  FrontendResultSchema,
  WorkspaceRunSchema,
} from '@maelstrom-co/agui-protocol';
import { Orchestrator } from '@maelstrom-co/client';
import { createEngine } from '@maelstrom-co/engine';
import {
  InstanceId,
  ok,
  SessionId,
  TilingResponseSchema,
  VesselId,
} from '@maelstrom-co/protocol';
import { z } from 'zod';

import { GoalRunner, type WorkspaceRequest } from '../src/browser/goal-runner';
import { bindWorkspaceActions } from '../src/browser/workspace-actions';
import { WorkspaceConnector } from '../src/browser/workspace-connector';
import { WorkspaceState } from '../src/browser/workspace-state';
import {
  applyRecordCommand,
  emptyRecords,
  RecordsSchema,
} from '../src/records';
import { fixedGoalHost } from '../src/server/external-goal-host';
import { LocalWorkspaceHost } from '../src/server/http-host';
import {
  SqlPlanStorage,
  type WorkspaceDatabase,
} from '../src/server/sql-plan-storage';
import { SqlWorkspaceRepository } from '../src/server/sql-workspace-repository';
import {
  calendarVessel,
  journalVessel,
  labsVessel,
  mapVessel,
  tasksVessel,
  weatherVessel,
} from '../src/vessels/definitions';
import { type HostScenario, independentHost } from './independent-host';

const origin = 'http://localhost:5173';
const upstream = 'https://independent.invalid/run';
const serviceCredential = 'fixture-service-credential';
const visitorKey = 'fixture-visitor-key';
const bootstrap = z.object({
  bindingId: z.string(),
  sessionId: z.string(),
  threadId: z.string(),
  records: RecordsSchema,
});

async function fixture(
  scenario: HostScenario,
  options: {
    tamper?: (input: RunAgentInput) => void;
    substituteAutomaticRequest?: boolean;
  } = {},
) {
  const db = new Database(':memory:');
  const driver: WorkspaceDatabase = {
    exec(query, ...params) {
      if (query.startsWith('CREATE TABLE')) {
        db.exec(query);
        return [];
      }
      return db.query(query).all(...params);
    },
    transaction: (body) => db.transaction(body)(),
  };
  const storage = new SqlPlanStorage(driver);
  const seeded = applyRecordCommand(emptyRecords(), {
    kind: 'journal.create',
    title: 'Existing entry',
    date: '2026-11-08',
  }).records;
  seeded.revision = 8;
  driver.exec(
    'INSERT INTO workspace_records (id, payload) VALUES (1, ?)',
    JSON.stringify(seeded),
  );
  const agent = independentHost(scenario, serviceCredential);
  const host = new LocalWorkspaceHost(
    origin,
    {
      goalHost: fixedGoalHost(
        upstream,
        serviceCredential,
        Object.assign(
          (input: RequestInfo | URL, init?: RequestInit) => {
            expect(init?.redirect).toBe('error');
            return agent.post(new Request(input, init));
          },
          { preconnect: fetch.preconnect },
        ),
      ),
      engine: (key) => {
        expect(key).toBe(visitorKey);
        return createEngine({
          retry: false,
          logger: { debug() {}, info() {}, warn() {}, error() {} },
          planner: async ({ request }) => {
            const goal = request.context.updateReasons.find(
              (reason) => reason.type === 'user_intent',
            );
            const append = goal?.intent.match(
              /^Append 旅 to (.+) at version (\d+)$/,
            );
            const view = goal?.intent.startsWith('Show');
            return ok(
              TilingResponseSchema.parse({
                type: 'plan',
                rationale: 'External workspace fixture',
                userMessage: 'Journal',
                layout: {
                  tree: ['ID:journal-main'],
                  instances: [
                    {
                      instanceId: 'journal-main',
                      vesselId: 'journal',
                      variant: append ? 'entry' : 'list',
                    },
                  ],
                },
                executionPlan: view
                  ? []
                  : [
                      {
                        instanceId: 'journal-main',
                        action: append ? 'writeContent' : 'createEntry',
                        paramsJson: JSON.stringify(
                          append
                            ? {
                                id: append[1],
                                version: Number(append[2]),
                                text: '旅',
                              }
                            : {
                                title:
                                  scenario === 'refused' ? 'Wrong title' : '旅',
                                date: '2026-11-09',
                              },
                        ),
                      },
                    ],
              }),
            );
          },
        });
      },
    },
    new SqlWorkspaceRepository(driver, origin),
  );
  let cookie = '';
  let binding = '';
  const submitted: RunAgentInput[] = [];
  const operations: unknown[] = [];
  const exchangeKinds: string[] = [];
  const post = async (
    path: string,
    body: unknown,
    signal?: AbortSignal,
    bindingId = binding,
  ) => {
    const response = await host.fetch(
      new Request(`${origin}${path}`, {
        method: 'POST',
        headers: {
          origin,
          'content-type': 'application/json',
          'x-workspace-binding': bindingId,
          cookie,
          'x-openai-key': visitorKey,
        },
        signal,
        body: JSON.stringify(body),
      }),
    );
    cookie = response.headers.getSetCookie()[0]?.split(';')[0] ?? cookie;
    return response;
  };
  const data = bootstrap.parse(
    await (await post('/api/workspace/bootstrap', {})).json(),
  );
  binding = data.bindingId;
  const request: WorkspaceRequest = async (path, body, signal) => {
    if (path === '/api/goal') {
      const input = RunAgentInputSchema.parse(body);
      submitted.push(structuredClone(input));
      if (input.parentRunId) options.tamper?.(input);
      return post(path, input, signal);
    }
    if (path === '/api/workspace/operations') operations.push(body);
    return post(path, body, signal);
  };
  const connector = new WorkspaceConnector(async (message, signal) => {
    const frame = JSON.parse(message.frame);
    const input = WorkspaceRunSchema.parse(frame.input);
    const { forwardedProps } = input;
    exchangeKinds.push(forwardedProps.kind);
    const exchange =
      options.substituteAutomaticRequest && forwardedProps.kind === 'plan'
        ? {
            ...message,
            frame: JSON.stringify({
              ...frame,
              input: {
                ...input,
                forwardedProps: {
                  ...forwardedProps,
                  message: {
                    ...forwardedProps.message,
                    request: {
                      ...forwardedProps.message.request,
                      context: {
                        ...forwardedProps.message.request.context,
                        updateReasons: [
                          {
                            type: 'chart_resize',
                            previous: { rows: 6, columns: 5 },
                            current: { rows: 6, columns: 6 },
                          },
                        ],
                      },
                    },
                  },
                },
              },
            }),
          }
        : message;
    const response = await request('/api/workspace/exchange', exchange, signal);
    if (
      (scenario === 'unknown' || scenario === 'retry-unknown') &&
      forwardedProps.kind === 'applied'
    )
      throw new Error('Lost application acknowledgment response.');
    if (!response.ok) throw new Error('Application exchange stopped.');
    return z.array(z.unknown()).parse(await response.json());
  });
  const orchestrator = new Orchestrator(connector, {
    sessionId: SessionId(data.sessionId),
    vessels: [
      calendarVessel,
      journalVessel,
      tasksVessel,
      weatherVessel,
      labsVessel,
      mapVessel,
    ],
  });
  const state = new WorkspaceState(data.records, connector, request);
  const unbind = bindWorkspaceActions(orchestrator.commandProcessor, state);
  const runner = new GoalRunner(
    data.threadId,
    request,
    connector,
    orchestrator,
  );
  await orchestrator.connect();
  return {
    runner,
    data,
    agent,
    seeded,
    storage,
    submitted,
    operations,
    exchangeKinds,
    orchestrator,
    post,
    async close() {
      agent.release();
      await runner.stop(false);
      state.dispose();
      unbind();
      await orchestrator.dispose();
      db.close();
    },
  };
}

function lastResult(input: RunAgentInput) {
  const message = input.messages.at(-1);
  if (message?.role !== 'tool' || typeof message.content !== 'string')
    throw new Error('Expected a standard tool message.');
  return FrontendResultSchema.parse(JSON.parse(message.content));
}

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
      const saved = f.storage.load().records;
      expect(saved.revision).toBe(scenario === 'refused' ? 8 : 9);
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
