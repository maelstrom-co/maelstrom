import { expect, test } from 'bun:test';
import { arch, platform, release } from 'node:os';

import { InstanceId } from '@maelstrom-co/protocol';
import { fakeText } from '@tanstack/ai/testing';
import { z } from 'zod';

import {
  RecordCommandSchema,
  type RecordCommand,
  type Records,
} from '../src/records';
import { fixture, lastResult } from './external-workspace-driver';
import { journalWorkload } from './independent-host';
import {
  ackDeadline,
  native,
  openWorkspace,
  previousResult,
  receipt,
  screenCall,
} from './native-workspace-driver';
import { comparisonChart, journalPlan } from './workspace-test-ledger';

const scenarios = ['view', 'dependent', 'ack-not-delivered'] as const;
type Scenario = (typeof scenarios)[number];
const owners = ['native', 'external'] as const;
type Owner = (typeof owners)[number];
const { create, text } = journalWorkload;
const goal = (scenario: Scenario) =>
  scenario === 'view' ? journalWorkload.view : journalWorkload.goal;
const answer: Record<Scenario, string> = {
  view: journalWorkload.viewReply,
  dependent: journalWorkload.dependentReply,
  'ack-not-delivered': journalWorkload.unknownReply,
};
function toolResults(
  input: Awaited<ReturnType<typeof fixture>>['agent']['arrivals'],
) {
  return input.flatMap((run) => {
    const message = run.messages.at(-1);
    return message?.role === 'tool'
      ? [{ runId: run.runId, toolCallId: message.toolCallId }]
      : [];
  });
}
type Link = {
  kind: string;
  id?: string;
  delivered: boolean;
  responded: boolean;
  completed: boolean | undefined;
  index?: number;
};
const operationIdentity = z.object({
  requestId: z.string(),
  index: z.number(),
});
type Sample = {
  ms: number;
  work: Record<string, number>;
  communication: Record<
    string,
    {
      attempts: number;
      completed: number;
      responses: number;
      notDelivered: number;
      failed: number;
      pending: number;
    }
  >;
  trace: unknown;
};

function countLinks(links: Link[]): Sample['communication'] {
  const report: Sample['communication'] = {};
  for (const { kind, delivered, completed, responded } of links) {
    const counts = (report[kind] ??= {
      attempts: 0,
      completed: 0,
      responses: 0,
      notDelivered: 0,
      failed: 0,
      pending: 0,
    });
    counts.attempts++;
    counts.completed += Number(completed === true);
    counts.responses += Number(responded);
    counts.notDelivered += Number(!delivered);
    counts.failed += Number(completed === false);
    counts.pending += Number(completed === undefined);
  }
  return report;
}

function assertRecords(scenario: Scenario, records: Records, seeded: Records) {
  if (scenario === 'view') {
    expect(records).toEqual(seeded);
    return;
  }
  const dependent = scenario === 'dependent';
  expect(records.revision).toBe(dependent ? 10 : 9);
  expect(records.journal).toHaveLength(2);
  const [entry, distractor] = records.journal;
  expect(entry).toMatchObject({
    title: create.title,
    date: create.date,
    content: dependent ? text : '',
    version: dependent ? 2 : 1,
  });
  expect(distractor).toEqual(seeded.journal[0]);
  expect(entry.id).not.toBe(distractor.id);
}

function assertInitial(
  orchestrator: ReturnType<typeof native>['orchestrator'],
) {
  expect(orchestrator.chartManager.store.state.chartDimensions).toEqual({
    columns: 12,
    rows: 8,
  });
  expect(orchestrator.commandProcessor.store.state.layout).toMatchObject({
    tree: comparisonChart.tree,
  });
}

function assertChart(
  scenario: Scenario,
  orchestrator: ReturnType<typeof native>['orchestrator'],
) {
  const { layout, instances } = orchestrator.commandProcessor.store.state;
  expect(layout).toMatchObject({ tree: ['ID:journal-main'] });
  expect(instances.get(InstanceId('journal-main'))).toMatchObject({
    vesselId: 'journal',
    variant: scenario === 'view' ? 'list' : 'entry',
  });
}

async function runNative(scenario: Scenario): Promise<Sample> {
  const store = openWorkspace();
  const model = fakeText();
  const drop = scenario === 'ack-not-delivered';
  const results: ReturnType<typeof previousResult>[] = [];
  const commands: (RecordCommand | null)[] = [];
  model.setResponses([
    {
      toolCalls: [
        screenCall(
          'create',
          scenario === 'view' ? goal(scenario) : journalWorkload.createIntent,
          scenario === 'view' ? null : create,
        ),
      ],
    },
    ({ request }) => {
      const result = previousResult(request, 'create');
      results.push(result);
      if (scenario !== 'dependent') return { text: answer[scenario] };
      const target = receipt.parse(result.applicationEvidence);
      return {
        toolCalls: [
          screenCall(
            'append',
            `Append ${text} to ${target.recordId} at version ${target.version}`,
            {
              kind: 'journal.append',
              target: { id: target.recordId, version: target.version },
              text,
            },
          ),
        ],
      };
    },
    ({ request }) => {
      results.push(previousResult(request, 'append'));
      return { text: answer[scenario] };
    },
  ]);
  const browser = native(store, await store.open(), model, {
    comparison: true,
    holdAck: drop,
    planner: async ({ request }) => {
      const [reason] = request.context.updateReasons;
      if (reason?.type !== 'user_intent')
        throw new Error('Unexpected automatic plan.');
      const command = RecordCommandSchema.nullable().parse(
        reason.referents?.expectedMutation,
      );
      commands.push(command);
      return journalPlan(request, command, scenario === 'view');
    },
  });
  try {
    await browser.orchestrator.connect();
    assertInitial(browser.orchestrator);
    const start = performance.now();
    const finished = browser.submit('text', goal(scenario));
    const held = drop ? await browser.acknowledged : undefined;
    const callsAtCut = model.state.callCount;
    if (held) browser.expireAck();
    const terminal = await finished;
    const ms = performance.now() - start;
    expect(terminal).toMatchObject({ status: 'finished' });
    expect(browser.events.at(-1)).toMatchObject({
      type: 'finished',
      reply: answer[scenario],
    });
    assertChart(scenario, browser.orchestrator);
    const { records, plans } = store.storage.load();
    assertRecords(scenario, records, store.seeded);
    const [first, second] = browser.changes();
    expect(browser.changes()).toHaveLength(scenario === 'dependent' ? 2 : 1);
    expect(results[0]).toEqual({
      changeId: first.changeId,
      status: drop ? 'unknown' : 'applied',
      ...(scenario === 'dependent' && {
        applicationEvidence: { recordId: records.journal[0].id, version: 1 },
      }),
    });
    if (second) {
      expect(results[1]).toMatchObject({
        changeId: second.changeId,
        status: 'applied',
        applicationEvidence: { recordId: records.journal[0].id, version: 2 },
      });
      const storedReceipt = plans.find(
        ({ native }) => native?.changeId === second.changeId,
      )?.receipt;
      if (!storedReceipt) throw new Error('Missing stored append receipt.');
      const committedEntry = storedReceipt.records.journal.find(
        ({ id }) => id === storedReceipt.recordId,
      );
      if (!committedEntry)
        throw new Error('Missing entry in the append receipt.');
      expect(results[1].applicationEvidence).toEqual({
        recordId: storedReceipt.recordId,
        version: committedEntry.version,
      });
      expect(commands[1]).toMatchObject({
        kind: 'journal.append',
        target: { id: records.journal[0].id, version: 1 },
        text: '旅',
      });
    }
    const commits = plans.filter((plan) => plan.receipt);
    expect(browser.operations).toEqual(
      commits.map(({ response, effect }) => ({
        requestId: response.requestId,
        index: effect?.index,
      })),
    );
    if (drop) {
      expect(held?.status).toBe('applied');
      expect(browser.operationResponses).toEqual([200]);
      expect(callsAtCut).toBe(1);
      expect(commits[0].native?.confirmed).toBeUndefined();
      expect(terminal).toMatchObject({
        changeErrors: [{ changeId: first.changeId, code: 'ui_ack_timeout' }],
      });
    }
    const utterances = browser.inputs.filter(
      (input) => input.type === 'utterance',
    );
    const accepted = browser.events.filter(
      (event) => event.type === 'accepted',
    );
    const sentTerminals = browser.events.filter(
      (event) => event.type === 'finished',
    );
    const receivedTerminals = browser.clientEvents.filter(
      (event) => event.type === 'finished',
    );
    const sentChanges = browser.changes();
    const receivedChanges = browser.clientEvents.filter(
      (event) => event.type === 'ui_change',
    );
    const ackAttempts = browser.inputs.filter(
      (input) => input.type === 'ui_applied',
    );
    const arrivedAcks = [...browser.receivedInputs].filter(
      (input) => input.type === 'ui_applied',
    );
    const toolCalls = browser.events.filter(
      (event) => event.type === 'tool_call' && event.name === 'change_screen',
    );
    expect(accepted).toEqual([
      expect.objectContaining({ inputId: utterances[0].inputId }),
    ]);
    expect(sentTerminals.map(({ runId }) => runId)).toEqual(
      accepted.flatMap(({ runId }) => (runId === null ? [] : [runId])),
    );
    expect(receivedTerminals).toEqual(sentTerminals);
    expect(terminal).toMatchObject({
      inputId: utterances[0].inputId,
      runId: accepted[0].runId,
    });
    expect(receivedChanges).toEqual(sentChanges);
    expect(ackAttempts.map(({ changeId }) => changeId)).toEqual(
      receivedChanges.map(({ changeId }) => changeId),
    );
    expect(arrivedAcks).toEqual(drop ? [] : ackAttempts);
    expect(browser.operationLinks.map(({ status }) => status)).toEqual(
      commits.map(() => 200),
    );
    const links: Link[] = [
      ...utterances.map((utterance) => ({
        kind: 'utterance/terminal',
        id: utterance.inputId,
        delivered: browser.receivedInputs.has(utterance),
        responded: sentTerminals.some(({ runId }) =>
          accepted.some(
            (event) =>
              event.runId === runId && event.inputId === utterance.inputId,
          ),
        ),
        completed: receivedTerminals.some(({ runId }) =>
          accepted.some(
            (event) =>
              event.runId === runId && event.inputId === utterance.inputId,
          ),
        ),
      })),
      ...sentChanges.map((change) => ({
        kind: 'ui_change/ui_applied',
        id: change.changeId,
        delivered: receivedChanges.some(
          ({ changeId }) => changeId === change.changeId,
        ),
        responded: ackAttempts.some(
          ({ changeId }) => changeId === change.changeId,
        ),
        completed: arrivedAcks.some(
          ({ changeId }) => changeId === change.changeId,
        ),
      })),
      ...ackAttempts.map((ack) => ({
        kind: 'ui_applied return',
        id: ack.changeId,
        delivered: browser.receivedInputs.has(ack),
        responded: false,
        completed: browser.receivedInputs.has(ack),
      })),
      ...browser.operationLinks.map(({ input, received, status }) => ({
        kind: 'operation',
        id: operationIdentity.parse(input).requestId,
        delivered: received,
        responded: status !== undefined,
        completed: status === undefined ? undefined : status === 200,
      })),
    ];
    return {
      ms,
      work: {
        initial: accepted.length,
        adapter: model.state.callCount,
        foreign: 0,
        continuation: 0,
        planner: commands.length,
        tool: toolCalls.length,
        toolResults: results.length,
        terminals: receivedTerminals.length,
        operation: browser.operations.length,
        commits: commits.length,
        llm: 0,
        plannerLLM: 0,
      },
      communication: countLinks(links),
      trace: {
        first: {
          change: 'C1',
          request: 'P1',
          action: drop ? 0 : undefined,
          adapterStatus: results[0].status,
          ack: drop ? 'held before Agent Session' : 'sent',
        },
      },
    };
  } finally {
    await browser.close();
    store.db.close();
  }
}

async function runExternal(scenario: Scenario): Promise<Sample> {
  const drop = scenario === 'ack-not-delivered';
  const f = await fixture(drop ? 'unknown' : scenario, {
    comparison: true,
    dropAckBeforeDelivery: drop,
  });
  try {
    assertInitial(f.orchestrator);
    const start = performance.now();
    const terminal = await f.runner.run(goal(scenario));
    const ms = performance.now() - start;
    expect(terminal.status).toBe(drop ? 'unknown' : 'completed');
    expect(terminal.message).toContain(answer[scenario]);
    assertChart(scenario, f.orchestrator);
    const { records, plans } = f.storage.load();
    assertRecords(scenario, records, f.seeded);
    const commits = plans.filter((plan) => plan.receipt);
    const results = f.agent.received
      .filter((input) => input.messages.at(-1)?.role === 'tool')
      .map(lastResult);
    const continuations = f.agent.arrivals.filter(
      (input) => input.parentRunId !== undefined,
    );
    const emittedCalls = f.agent.emitted.flatMap(({ runId, callId }) =>
      callId ? [{ runId, callId }] : [],
    );
    const terminalRuns = f.agent.emitted.filter(
      ({ callId }) => callId === undefined,
    );
    expect(f.submitted.map(({ runId }) => runId)).toEqual(
      f.agent.arrivals.map(({ runId }) => runId),
    );
    expect(terminalRuns.map(({ runId }) => runId)).toEqual(
      f.agent.arrivals.map(({ runId }) => runId),
    );
    expect(
      f.links
        .filter(({ kind, completed }) => kind === 'goal' && completed)
        .map(({ id }) => id),
    ).toEqual(terminalRuns.map(({ runId }) => runId));
    expect(
      f.links
        .filter(({ kind, completed }) => kind === 'foreign' && completed)
        .map(({ id }) => id),
    ).toEqual(terminalRuns.map(({ runId }) => runId));
    const returned = toolResults(f.agent.arrivals);
    expect(returned).toEqual(toolResults(f.submitted));
    expect(
      continuations.map(({ runId, parentRunId }) => ({ runId, parentRunId })),
    ).toEqual(
      emittedCalls.map(({ runId }, index) => ({
        runId: returned[index]?.runId,
        parentRunId: runId,
      })),
    );
    expect(returned.map(({ toolCallId }) => toolCallId)).toEqual(
      emittedCalls.map(({ callId }) => callId),
    );
    expect(results[0]).toMatchObject({
      status: drop ? 'unknown' : 'applied',
      requestId: plans[0].response.requestId,
    });
    if (scenario === 'dependent') {
      expect(results).toMatchObject([
        {
          effect: 'write',
          evidence: { recordId: records.journal[0].id, version: 1 },
        },
        {
          effect: 'write',
          evidence: { recordId: records.journal[0].id, version: 2 },
        },
      ]);
      expect(plans[1].effect?.command).toMatchObject({
        kind: 'journal.append',
        target: { id: records.journal[0].id, version: 1 },
        text,
      });
    } else {
      expect(results[0]).not.toHaveProperty('evidence');
    }
    if (drop) {
      expect(commits[0].accepted).toBeUndefined();
      expect(f.links.find(({ kind }) => kind === 'applied')).toMatchObject({
        delivered: false,
        responded: false,
        completed: false,
      });
    }
    expect(f.operations).toEqual(
      commits.map(({ response, effect }) => ({
        requestId: response.requestId,
        index: effect?.index,
      })),
    );
    for (const input of f.agent.received) {
      expect(JSON.stringify(input)).not.toMatch(
        /demo[.:]|fixture-visitor-key|Existing entry/,
      );
      expect(input.tools.map(({ name }) => name)).toEqual(['apply_workspace']);
    }
    const prior = f.agent.received[0];
    expect(prior.messages).toEqual([
      expect.objectContaining({ role: 'user', content: goal(scenario) }),
    ]);
    expect(f.agent.received[1].parentRunId).toBe(prior.runId);
    expect(f.agent.received[1].messages.at(-2)).toMatchObject({
      role: 'assistant',
      toolCalls: [expect.objectContaining({ id: results[0].toolCallId })],
    });
    for (const headers of f.agent.headerNames)
      expect(
        headers.filter((header) =>
          /^(cookie|x-|proxy-authorization)/.test(header),
        ),
      ).toEqual([]);
    return {
      ms,
      work: {
        initial: f.agent.arrivals.filter(
          (input) =>
            !input.parentRunId && input.messages.at(-1)?.role === 'user',
        ).length,
        adapter: 0,
        foreign: f.agent.arrivals.length,
        continuation: continuations.length,
        planner: f.planned.length,
        tool: emittedCalls.length,
        toolResults: returned.length,
        terminals: terminalRuns.length,
        operation: f.operations.length,
        commits: commits.length,
        llm: 0,
        plannerLLM: 0,
      },
      communication: countLinks(f.links),
      trace: {
        first: {
          run: 'R1',
          call: results[0].toolCallId,
          request: 'P1',
          action: drop ? 0 : undefined,
          hostStatus: results[0].status,
          ack: drop ? 'cut before exchange receiver' : 'sent',
        },
      },
    };
  } finally {
    await f.close();
  }
}

const drivers = { native: runNative, external: runExternal };
const repeats = process.env.WORKSPACE_COMPARISON_SAMPLES === '5' ? 5 : 0;
test('paired six-Vessel typed goal workloads', async () => {
  const cells: { owner: Owner; scenario: Scenario; samples: Sample[] }[] = [];
  for (const scenario of scenarios)
    for (const owner of owners) cells.push({ owner, scenario, samples: [] });
  for (let iteration = 0; iteration <= repeats; iteration++) {
    for (const scenario of scenarios) {
      const order = iteration % 2 === 0 ? owners : [...owners].reverse();
      for (const owner of order) {
        const sample = await drivers[owner](scenario);
        const operations =
          scenario === 'view' ? 0 : scenario === 'dependent' ? 2 : 1;
        const tools = Math.max(1, operations);
        expect(sample.work).toEqual({
          initial: 1,
          adapter: owner === 'native' ? tools + 1 : 0,
          foreign: owner === 'external' ? tools + 1 : 0,
          continuation: owner === 'external' ? tools : 0,
          planner: tools,
          tool: tools,
          toolResults: tools,
          terminals: owner === 'external' ? tools + 1 : 1,
          operation: operations,
          commits: operations,
          llm: 0,
          plannerLLM: 0,
        });
        if (iteration > 0) {
          const cell = cells.find(
            (cell) => cell.owner === owner && cell.scenario === scenario,
          );
          if (!cell)
            throw new Error(`Missing measurement cell: ${owner}/${scenario}`);
          cell.samples.push(sample);
        }
      }
    }
  }
  if (!repeats) return;
  console.log(
    JSON.stringify(
      {
        environment: {
          platform: platform(),
          arch: arch(),
          release: release(),
          bun: Bun.version,
          nodeCompatibility: process.version,
        },
        setup: {
          grid: '12x8',
          initial: 'Tasks list',
          seed: 'Journal distractor/revision 8',
          date: create.date,
          locale:
            'fixed English input with literal date; no locale-dependent date formatting',
          retry: false,
          deadlineMs: ackDeadline,
          deadlineFiredManually: true,
          transport:
            'in-process native duplex and browser/app HTTP-shaped calls; physical loopback HTTP app/foreign SSE',
          endpoints: 'client settled result; no DOM',
          excluded: 'setup, post-terminal assertions and cleanup',
          warmup: 1,
          firstMeasuredOrder: 'external, native',
          repeats,
        },
        work: cells.map(({ owner, scenario, samples }) => ({
          owner,
          scenario,
          samples: samples.length,
          counts: [
            ...new Set(samples.map(({ work }) => JSON.stringify(work))),
          ].map((value) => JSON.parse(value)),
          elapsedMs: samples
            .map(({ ms }) => ms)
            .sort((a, b) => a - b)
            .map((value) => Number(value.toFixed(2))),
          medianMs: Number(
            samples
              .map(({ ms }) => ms)
              .sort((a, b) => a - b)[2]
              .toFixed(2),
          ),
          minMs: Number(Math.min(...samples.map(({ ms }) => ms)).toFixed(2)),
          maxMs: Number(Math.max(...samples.map(({ ms }) => ms)).toFixed(2)),
        })),
        communication: cells.map(({ owner, scenario, samples }) => ({
          owner,
          scenario,
          counts: [
            ...new Set(
              samples.map(({ communication }) => JSON.stringify(communication)),
            ),
          ].map((value) => JSON.parse(value)),
        })),
        trace: cells
          .filter(({ scenario }) => scenario === 'ack-not-delivered')
          .map(({ owner, samples }) => ({
            owner,
            ...(samples[0].trace as object),
          })),
      },
      null,
      2,
    ),
  );
}, 45_000);
