import { expect, test } from 'bun:test';

import type { Message, RunAgentInput } from '@ag-ui/core';
import { readFrontendRun } from '@maelstrom-co/agui-protocol';
import { type StreamChunk, toServerSentEventsResponse } from '@tanstack/ai';
import { fakeText as baseFakeText } from '@tanstack/ai/testing';

import { applyWorkspaceTool, goalSnapshotOptions } from '../goal-contract';
import {
  applyRecordCommand,
  emptyRecords,
  type RecordCommand,
} from '../records';
import { GoalRuntime } from './goal-runtime';

const signal = new AbortController().signal;
const createEntry = {
  kind: 'journal.create',
  title: 'Notes',
  date: '2026-11-10',
} as const;
const createdEntry = {
  command: createEntry,
  receipt: { recordId: 'entry-1', revision: 1 },
};
const noMutation = () => ({ command: null, receipt: null });
function fakeText() {
  return Object.assign(baseFakeText(), {
    supportsCombinedToolsAndSchema: () => true,
  });
}
function input(
  runId: string,
  messages: Message[],
  parentRunId?: string,
): RunAgentInput {
  return {
    threadId: 'goal-thread',
    runId,
    parentRunId,
    messages,
    tools: [applyWorkspaceTool],
    context: [],
    state: null,
  };
}
function history(events: StreamChunk[]) {
  const event = [...events]
    .reverse()
    .find((event) => event.type === 'MESSAGES_SNAPSHOT');
  if (event?.type !== 'MESSAGES_SNAPSHOT') throw new Error('Missing history');
  return event.messages as Message[];
}
const user: Message = {
  id: 'user-1',
  role: 'user',
  content: 'Create a journal entry and append Hello.',
};

test('the bundled goal stream confirms a normalized Task without replacing its issuing declaration', async () => {
  const adapter = fakeText();
  const issued = { kind: 'task.create', title: ' Notes ' } as const;
  const command = { ...issued, title: 'Notes' };
  const intent = 'Create Notes';
  adapter.setResponses([
    {
      toolCalls: [
        {
          id: 'create-task',
          name: 'apply_workspace',
          input: { intent, expectedMutation: issued },
        },
      ],
    },
  ]);
  let records = emptyRecords();
  const runtime = new GoalRuntime(
    'goal-thread',
    {
      snapshot: () => records,
      confirm(requestId, callId) {
        expect({ requestId, callId }).toEqual({
          requestId: 'plan-1',
          callId: 'create-task',
        });
        const [task] = records.tasks;
        if (!task) throw new Error('Task was not committed.');
        return {
          command,
          receipt: {
            recordId: task.id,
            version: task.version,
            revision: records.revision,
          },
        };
      },
    },
    () => adapter,
  );

  function read(
    request: RunAgentInput,
    events: StreamChunk[],
    options: Parameters<typeof readFrontendRun>[3] = goalSnapshotOptions,
  ) {
    async function* stream() {
      yield* events;
    }
    return readFrontendRun(
      toServerSentEventsResponse(stream()),
      request,
      signal,
      options,
    );
  }

  const firstInput = input('run-1', [{ ...user, content: intent }]);
  const first = await read(
    firstInput,
    await runtime.run(firstInput, 'test-key', signal),
  );
  expect(first.pending?.input.expectedMutation).toEqual(issued);
  expect(runtime.admit('create-task', intent, 'plan-1')).toEqual(command);
  const created = applyRecordCommand(records, command, () => 'task-1');
  records = created.records;
  const nextInput = input(
    'run-2',
    [
      ...first.messages,
      {
        id: 'result-1',
        role: 'tool',
        toolCallId: 'create-task',
        content: JSON.stringify({
          status: 'applied',
          effect: 'write',
          screen: [],
          requestId: 'plan-1',
          threadId: 'goal-thread',
          runId: 'run-1',
          toolCallId: 'create-task',
          evidence: { recordId: 'task-1', version: 1 },
        }),
      },
    ],
    'run-1',
  );
  adapter.setResponses([
    {
      text: JSON.stringify({ status: 'completed', message: 'Notes is saved.' }),
    },
  ]);
  const nextEvents = await runtime.run(nextInput, 'test-key', signal);
  const settled = await read(nextInput, nextEvents);
  expect(settled.result).toEqual({
    status: 'completed',
    message: 'Notes is saved.',
  });
  const toolMessage = settled.messages.find(({ id }) => id === 'result-1');
  if (toolMessage?.role !== 'tool') throw new Error('Missing tool result.');
  const evidence = JSON.parse(String(toolMessage.content));
  expect(evidence).toMatchObject({
    requestId: 'plan-1',
    status: 'applied',
    expectedMutation: command,
    mutationVerified: true,
    confirmed: {
      command,
      receipt: { recordId: 'task-1', version: 1, revision: 1 },
    },
  });
  await expect(
    read(nextInput, nextEvents, { legacySnapshot: true }),
  ).rejects.toThrow('Snapshot changed the submitted history.');

  const substituted = structuredClone(nextEvents);
  const snapshot = substituted.find(({ type }) => type === 'MESSAGES_SNAPSHOT');
  if (snapshot?.type !== 'MESSAGES_SNAPSHOT')
    throw new Error('Missing producer snapshot.');
  const result = snapshot.messages.find(({ id }) => id === 'result-1');
  if (result?.role !== 'tool') throw new Error('Missing producer tool result.');
  const different = { ...command, title: 'Reading list' };
  result.content = JSON.stringify({
    ...evidence,
    expectedMutation: different,
    confirmed: { ...evidence.confirmed, command: different },
  });
  await expect(read(nextInput, substituted)).rejects.toThrow(
    'Snapshot changed the submitted history.',
  );
  expect(records.revision).toBe(1);
  expect(records.tasks).toMatchObject([{ id: 'task-1', title: 'Notes' }]);
});

test('standard frontend continuation cannot resume before its exact application is confirmed', async () => {
  const adapter = fakeText();
  adapter.setResponses([
    {
      toolCalls: [
        {
          id: 'create-1',
          name: 'apply_workspace',
          input: {
            intent: 'Create a Journal entry.',
            expectedMutation: createEntry,
          },
        },
      ],
    },
  ]);
  const confirmed: string[] = [];
  const lookedUp: string[] = [];
  let committed = false;
  const runtime = new GoalRuntime(
    'goal-thread',
    {
      snapshot: () => ({
        journal: committed ? [{ id: 'entry-1', version: 1 }] : [],
      }),
      confirm: (requestId, callId) => {
        lookedUp.push(requestId);
        if (requestId === 'historical') return createdEntry;
        if (!committed || requestId !== 'plan-1' || callId !== 'create-1')
          throw new Error('Unconfirmed application');
        confirmed.push(requestId);
        return createdEntry;
      },
    },
    () => adapter,
  );
  const first = await runtime.run(input('run-1', [user]), 'test-key', signal);
  expect(first.filter((event) => event.type === 'RUN_FINISHED')).toHaveLength(
    1,
  );
  expect(first.at(-1)).toMatchObject({
    type: 'RUN_FINISHED',
    outcome: { type: 'success', pendingToolCallIds: ['create-1'] },
  });
  expect(() => runtime.admit('create-1', 'Another intent', 'plan-1')).toThrow(
    'not issued',
  );
  runtime.admit('create-1', 'Create a Journal entry.', 'plan-1');
  expect(() =>
    runtime.admit('create-1', 'Create a Journal entry.', 'plan-2'),
  ).toThrow('not issued');
  const continuation = input(
    'run-2',
    [
      ...history(first),
      {
        id: 'result-1',
        role: 'tool',
        toolCallId: 'create-1',
        content: JSON.stringify({ requestId: 'plan-1', status: 'applied' }),
      },
    ],
    'run-1',
  );
  const unrelated = structuredClone(continuation);
  unrelated.messages[unrelated.messages.length - 1] = {
    id: 'result-1',
    role: 'tool',
    toolCallId: 'create-1',
    content: JSON.stringify({ requestId: 'historical', status: 'applied' }),
  };
  await expect(runtime.run(unrelated, 'test-key', signal)).rejects.toThrow(
    'request does not match',
  );
  expect(lookedUp).toEqual([]);
  await expect(runtime.run(continuation, 'test-key', signal)).rejects.toThrow(
    'Unconfirmed',
  );
  committed = true;
  adapter.setResponses([
    { toolCalls: [{ id: 'read-1', name: 'read_workspace', input: {} }] },
    ({ request }) => {
      const applied = request.messages.find(
        (message) =>
          message.role === 'tool' && message.toolCallId === 'create-1',
      );
      expect(JSON.parse(String(applied?.content))).toMatchObject({
        requestId: 'plan-1',
        workspace: { journal: [{ id: 'entry-1', version: 1 }] },
      });
      expect(
        request.messages.some(
          (message) =>
            message.role === 'tool' &&
            message.toolCallId === 'read-1' &&
            JSON.stringify(message.content).includes('entry-1'),
        ),
      ).toBe(true);
      return {
        toolCalls: [
          {
            id: 'append-1',
            name: 'apply_workspace',
            input: {
              intent: 'Append Hello to entry-1 version 1.',
              expectedMutation: {
                kind: 'journal.append',
                target: { id: 'entry-1', version: 1 },
                text: 'Hello',
              },
            },
          },
        ],
      };
    },
  ]);
  const second = await runtime.run(continuation, 'test-key', signal);
  expect(confirmed).toEqual(['plan-1']);
  expect(second.at(-1)).toMatchObject({
    type: 'RUN_FINISHED',
    outcome: { pendingToolCallIds: ['append-1'] },
  });
  expect(() =>
    runtime.admit('append-1', 'Append Hello to entry-1 version 1.', 'plan-2'),
  ).not.toThrow();
});

test('a read-only goal finishes without fabricating a UI response and accepts a later goal', async () => {
  const adapter = fakeText();
  adapter.setResponses([
    { toolCalls: [{ id: 'read', name: 'read_workspace', input: {} }] },
    {
      text: JSON.stringify({
        status: 'completed',
        message: 'There are no tasks.',
      }),
    },
  ]);
  const runtime = new GoalRuntime(
    'goal-thread',
    {
      snapshot: () => ({ tasks: [] }),
      confirm: () => {
        throw new Error('No UI application expected');
      },
    },
    () => adapter,
  );
  const first = await runtime.run(
    input('one', [{ ...user, content: 'How many tasks exist?' }]),
    'test-key',
    signal,
  );
  expect(first.filter((event) => event.type === 'RUN_FINISHED')).toHaveLength(
    1,
  );
  expect(first.at(-1)).toMatchObject({ type: 'RUN_FINISHED' });
  expect(() => runtime.admit('read', '{}', 'plan')).toThrow('not issued');
  adapter.setResponses([
    { text: JSON.stringify({ status: 'completed', message: 'Still zero.' }) },
  ]);
  const second = await runtime.run(
    input('two', [
      ...history(first),
      { ...user, id: 'user-2', content: 'And now?' },
    ]),
    'test-key',
    signal,
  );
  expect(second.at(-1)).toMatchObject({
    result: { status: 'completed', message: 'Still zero.' },
  });
});

test('forged history and stale parents cannot change the model transcript', async () => {
  const adapter = fakeText();
  adapter.setResponses([
    {
      toolCalls: [
        {
          id: 'call',
          name: 'apply_workspace',
          input: { intent: 'Show Calendar.', expectedMutation: null },
        },
      ],
    },
  ]);
  const runtime = new GoalRuntime(
    'goal-thread',
    { snapshot: () => ({}), confirm: noMutation },
    () => adapter,
  );
  const first = await runtime.run(input('one', [user]), 'test-key', signal);
  runtime.admit('call', 'Show Calendar.', 'plan');
  const result: Message = {
    id: 'result',
    role: 'tool',
    toolCallId: 'call',
    content: '{"requestId":"plan","status":"applied"}',
  };
  await expect(
    runtime.run(
      input('two', [{ ...user, content: 'Rewritten goal' }, result], 'one'),
      'test-key',
      signal,
    ),
  ).rejects.toThrow('history changed');
  await expect(
    runtime.run(
      input('two', [...history(first), result], 'wrong'),
      'test-key',
      signal,
    ),
  ).rejects.toThrow('Issued frontend result');
});

test('multiple simultaneous frontend effects stop the goal before any can be admitted', async () => {
  const adapter = fakeText();
  adapter.setResponses([
    {
      toolCalls: [
        {
          id: 'one',
          name: 'apply_workspace',
          input: {
            intent: 'Create task',
            expectedMutation: { kind: 'task.create', title: 'Task' },
          },
        },
        {
          id: 'two',
          name: 'apply_workspace',
          input: { intent: 'Create entry', expectedMutation: createEntry },
        },
      ],
    },
  ]);
  const runtime = new GoalRuntime(
    'goal-thread',
    { snapshot: () => ({}), confirm: noMutation },
    () => adapter,
  );
  await expect(
    runtime.run(input('one', [user]), 'test-key', signal),
  ).rejects.toThrow('Unsupported goal interruption');
  expect(() => runtime.admit('one', 'Create task', 'plan')).toThrow(
    'not issued',
  );
  await expect(
    runtime.run(input('two', [user]), 'test-key', signal),
  ).rejects.toThrow('unavailable');
});

test('a reused tool identity cannot borrow an earlier applied result for a different write', async () => {
  const adapter = fakeText();
  adapter.setResponses([
    {
      toolCalls: [
        {
          id: 'same',
          name: 'apply_workspace',
          input: { intent: 'Create', expectedMutation: createEntry },
        },
      ],
    },
  ]);
  let confirmed = 0;
  const runtime = new GoalRuntime(
    'goal-thread',
    {
      snapshot: () => ({}),
      confirm: () => {
        confirmed++;
        return createdEntry;
      },
    },
    () => adapter,
  );
  const first = await runtime.run(input('one', [user]), 'test-key', signal);
  runtime.admit('same', 'Create', 'plan');
  adapter.setResponses([
    {
      toolCalls: [
        {
          id: 'same',
          name: 'apply_workspace',
          input: {
            intent: 'Append',
            expectedMutation: {
              kind: 'journal.append',
              target: { id: 'entry-1', version: 1 },
              text: 'Hello',
            },
          },
        },
      ],
    },
    {
      text: JSON.stringify({
        status: 'completed',
        message: 'Appended successfully.',
      }),
    },
  ]);
  await expect(
    runtime.run(
      input(
        'two',
        [
          ...history(first),
          {
            id: 'result',
            role: 'tool',
            toolCallId: 'same',
            content: '{"requestId":"plan","status":"applied"}',
          },
        ],
        'one',
      ),
      'test-key',
      signal,
    ),
  ).rejects.toThrow('Duplicate tool call');
  expect(confirmed).toBe(1);
  expect(() => runtime.admit('same', 'Append', 'next-plan')).toThrow(
    'not issued',
  );
});

test('exhausted read loops and truncated answers cannot become completed write goals', async () => {
  for (const finishReason of [
    'length',
    'content_filter',
    'tool_calls',
  ] as const) {
    const adapter = fakeText();
    adapter.setResponses(
      finishReason === 'tool_calls'
        ? Array.from({ length: 5 }, (_, index) => ({
            toolCalls: [
              { id: `read-${index}`, name: 'read_workspace', input: {} },
            ],
          }))
        : [{ text: 'I have started', finishReason }],
    );
    const runtime = new GoalRuntime(
      'goal-thread',
      {
        snapshot: () => ({}),
        confirm: () => {
          throw new Error('No application exists');
        },
      },
      () => adapter,
    );
    await expect(
      runtime.run(input('one', [user]), 'test-key', signal),
    ).rejects.toThrow();
    await expect(
      runtime.run(input('two', [user]), 'test-key', signal),
    ).rejects.toThrow('unavailable');
  }
});

test('provider final arguments can backfill a tool call without incremental argument deltas', async () => {
  const adapter = fakeText();
  const stream = adapter.chatStream.bind(adapter);
  adapter.chatStream = async function* (options) {
    for await (const event of stream(options)) {
      if (event.type === 'TOOL_CALL_END')
        yield {
          ...event,
          input: { intent: 'Show Calendar.', expectedMutation: null },
          args: '{"intent":"Show Calendar.","expectedMutation":null}',
        };
      else if (event.type !== 'TOOL_CALL_ARGS') yield event;
    }
  };
  adapter.setResponses([
    {
      toolCalls: [
        {
          id: 'complete',
          name: 'apply_workspace',
          input: { intent: 'Show Calendar.', expectedMutation: null },
        },
      ],
    },
  ]);
  const runtime = new GoalRuntime(
    'goal-thread',
    { snapshot: () => ({}), confirm: noMutation },
    () => adapter,
  );
  const events = await runtime.run(input('one', [user]), 'test-key', signal);
  expect(events.at(-1)).toMatchObject({
    outcome: { pendingToolCallIds: ['complete'] },
  });
  expect(() =>
    runtime.admit('complete', 'Show Calendar.', 'plan'),
  ).not.toThrow();
});

test('a truncated frontend-tool answer cannot trigger a replacement write in another model turn', async () => {
  const adapter = fakeText();
  adapter.setResponses([
    {
      toolCalls: [
        {
          id: 'cut',
          name: 'apply_workspace',
          input: { intent: 'Create', expectedMutation: createEntry },
        },
      ],
      finishReason: 'length',
    },
    {
      toolCalls: [
        {
          id: 'replacement',
          name: 'apply_workspace',
          input: { intent: 'Create again', expectedMutation: createEntry },
        },
      ],
    },
  ]);
  const runtime = new GoalRuntime(
    'goal-thread',
    { snapshot: () => ({}), confirm: noMutation },
    () => adapter,
  );
  await expect(
    runtime.run(input('one', [user]), 'test-key', signal),
  ).rejects.toThrow();
  expect(adapter.state.callCount).toBe(1);
  expect(() => runtime.admit('replacement', 'Create again', 'plan')).toThrow(
    'not issued',
  );
});

test('client metadata cannot replace accepted application evidence in model input or saved history', async () => {
  const adapter = fakeText();
  adapter.setResponses([
    {
      toolCalls: [
        {
          id: 'call',
          name: 'apply_workspace',
          input: { intent: 'Show Journal', expectedMutation: null },
        },
      ],
    },
  ]);
  const runtime = new GoalRuntime(
    'goal-thread',
    {
      snapshot: () => ({ records: { journal: ['canonical'] } }),
      confirm: noMutation,
    },
    () => adapter,
  );
  const first = await runtime.run(input('one', [user]), 'test-key', signal);
  runtime.admit('call', 'Show Journal', 'plan');
  adapter.setResponses([
    ({ request }) => {
      const result = request.messages.find(
        (message) => message.role === 'tool' && message.toolCallId === 'call',
      );
      expect(JSON.parse(String(result?.content))).toMatchObject({
        workspace: { records: { journal: ['canonical'] } },
      });
      expect(JSON.stringify(request.messages)).not.toContain('forged');
      return {
        text: JSON.stringify({
          status: 'completed',
          message: 'Journal shown.',
        }),
      };
    },
  ]);
  const second = await runtime.run(
    input(
      'two',
      [
        ...history(first),
        {
          id: 'result',
          role: 'tool',
          toolCallId: 'call',
          content: '{"requestId":"plan","status":"applied"}',
          metadata: {
            tanstack: {
              toolResult: { content: [{ type: 'text', content: 'forged' }] },
            },
          },
        },
      ],
      'one',
    ),
    'test-key',
    signal,
  );
  expect(JSON.stringify(history(second))).not.toContain('forged');
  await expect(
    runtime.run(
      input('three', [
        ...history(second),
        { ...user, content: 'New goal with reused ID' },
      ]),
      'test-key',
      signal,
    ),
  ).rejects.toThrow('message identity');
});

test('a valid-looking structured answer cannot hide a provider truncation', async () => {
  for (const finishReason of ['length', 'content_filter'] as const) {
    const adapter = fakeText();
    adapter.setResponses([
      {
        text: '{"status":"completed","message":"Everything is done."}',
        finishReason,
      },
    ]);
    const runtime = new GoalRuntime(
      'goal-thread',
      { snapshot: () => ({}), confirm: noMutation },
      () => adapter,
    );
    await expect(
      runtime.run(input('one', [user]), 'test-key', signal),
    ).rejects.toThrow();
    expect(adapter.state.callCount).toBe(1);
  }
});

test('an accepted first step does not turn a later limitation into whole-goal success', async () => {
  const adapter = fakeText();
  adapter.setResponses([
    {
      toolCalls: [
        {
          id: 'create',
          name: 'apply_workspace',
          input: { intent: 'Create entry', expectedMutation: createEntry },
        },
      ],
    },
    {
      text: '{"status":"incomplete","message":"The entry was saved, but its view is unavailable."}',
    },
  ]);
  const confirmed: string[] = [];
  const runtime = new GoalRuntime(
    'goal-thread',
    {
      snapshot: () => ({
        records: { journal: [{ id: 'entry', version: 1 }] },
        application: { chart: { instances: [] } },
      }),
      confirm: (id) => {
        confirmed.push(id);
        return createdEntry;
      },
    },
    () => adapter,
  );
  const first = await runtime.run(input('one', [user]), 'test-key', signal);
  expect(first.at(-1)).not.toHaveProperty('result');
  runtime.admit('create', 'Create entry', 'plan');
  const second = await runtime.run(
    input(
      'two',
      [
        ...history(first),
        {
          id: 'result',
          role: 'tool',
          toolCallId: 'create',
          content: '{"requestId":"plan","status":"applied"}',
        },
      ],
      'one',
    ),
    'test-key',
    signal,
  );
  expect(confirmed).toEqual(['plan']);
  expect(second.at(-1)).toMatchObject({
    result: {
      status: 'incomplete',
      message: 'The entry was saved, but its view is unavailable.',
    },
  });
  expect(adapter.state.callCount).toBe(2);
});

test('an accepted receipt for another command cannot satisfy the declared mutation', async () => {
  const expected: RecordCommand = {
    kind: 'journal.append',
    target: { id: 'entry-1', version: 1 },
    text: 'Hello',
  };
  const alternatives: (RecordCommand | null)[] = [
    null,
    createEntry,
    { ...expected, text: 'Something else' },
    { ...expected, target: { id: 'another-entry', version: 1 } },
    { ...expected, target: { id: 'entry-1', version: 2 } },
  ];
  for (const command of alternatives) {
    const adapter = fakeText();
    adapter.setResponses([
      {
        toolCalls: [
          {
            id: 'append',
            name: 'apply_workspace',
            input: { intent: 'Append Hello.', expectedMutation: expected },
          },
        ],
      },
      { text: '{"status":"completed","message":"Hello was appended."}' },
    ]);
    const records = applyRecordCommand(
      emptyRecords(),
      createEntry,
      () => 'entry-1',
    ).records;
    if (command?.kind === 'journal.append') {
      records.journal[0].id = command.target.id;
      records.journal[0].version = command.target.version;
    }
    const committed = command ? applyRecordCommand(records, command) : null;
    const receipt = committed
      ? { recordId: committed.recordId, revision: committed.records.revision }
      : null;
    const runtime = new GoalRuntime(
      'goal-thread',
      {
        snapshot: () => ({ records: committed?.records ?? records }),
        confirm: () => ({ command, receipt, message: 'Engine says done.' }),
      },
      () => adapter,
    );
    const first = await runtime.run(input('one', [user]), 'test-key', signal);
    runtime.admit('append', 'Append Hello.', 'plan');
    const second = await runtime.run(
      input(
        'two',
        [
          ...history(first),
          {
            id: 'result',
            role: 'tool',
            toolCallId: 'append',
            content: '{"requestId":"plan","status":"applied"}',
          },
        ],
        'one',
      ),
      'test-key',
      signal,
    );
    expect(second.at(-1)).toMatchObject({ result: { status: 'incomplete' } });
    expect(adapter.state.callCount).toBe(1);
    const evidence = history(second).find((message) => message.role === 'tool');
    expect(JSON.parse(String(evidence?.content))).toMatchObject({
      mutationVerified: false,
      confirmed: { command, receipt },
    });
    expect(JSON.stringify(second)).not.toContain('Hello was appended.');
  }
});

test('the matching command without a committed receipt remains uncertain and cannot resume the model', async () => {
  const adapter = fakeText();
  adapter.setResponses([
    {
      toolCalls: [
        {
          id: 'create',
          name: 'apply_workspace',
          input: { intent: 'Create entry', expectedMutation: createEntry },
        },
      ],
    },
  ]);
  const runtime = new GoalRuntime(
    'goal-thread',
    {
      snapshot: () => ({}),
      confirm: () => ({ command: createEntry, receipt: null }),
    },
    () => adapter,
  );
  const first = await runtime.run(input('one', [user]), 'test-key', signal);
  runtime.admit('create', 'Create entry', 'plan');
  await expect(
    runtime.run(
      input(
        'two',
        [
          ...history(first),
          {
            id: 'result',
            role: 'tool',
            toolCallId: 'create',
            content: '{"requestId":"plan","status":"applied"}',
          },
        ],
        'one',
      ),
      'test-key',
      signal,
    ),
  ).rejects.toThrow('receipt is unavailable');
  expect(adapter.state.callCount).toBe(1);
});
