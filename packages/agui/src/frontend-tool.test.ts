import { expect, test } from 'bun:test';

import type { Message, RunAgentInput } from '@ag-ui/core';
import {
  APPLY_WORKSPACE,
  applyWorkspaceDescriptor,
  type FrontendInput,
  FrontendResultSchema,
  parseFrontendCall,
} from '@maelstrom-co/agui-protocol';
import { Ajv2020 } from 'ajv/dist/2020.js';

import { createFrontendToolHandler, readFrontendRun } from './browser.js';

const scope = { threadId: 'thread', runId: 'run', toolCallId: 'call' };
const complete = (id = scope.toolCallId) =>
  parseFrontendCall(
    { ...scope, toolCallId: id },
    {
      id,
      type: 'function',
      function: {
        name: APPLY_WORKSPACE,
        arguments: JSON.stringify({
          intent: 'Show the view',
          expectedMutation: null,
        }),
      },
    },
  );

const streamHeaders = { 'content-type': 'text/event-stream' };
const wireEvents = (events: unknown[]) =>
  events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');

function snapshotRun(
  messages: Message[],
  snapshot: Message[],
  legacySnapshot: boolean,
  events: unknown[] = [],
  normalizeLegacyDeclaration?: (
    input: FrontendInput,
  ) => FrontendInput['expectedMutation'],
) {
  return readFrontendRun(
    new Response(
      wireEvents([
        { ...scope, type: 'RUN_STARTED' },
        ...events,
        { type: 'MESSAGES_SNAPSHOT', messages: snapshot },
        { ...scope, type: 'RUN_FINISHED' },
      ]),
      { headers: streamHeaders },
    ),
    { ...scope, parentRunId: 'issuing-run', messages },
    new AbortController().signal,
    { legacySnapshot, normalizeLegacyDeclaration },
  );
}

test.each([
  { content: 'Show the view' },
  {
    content: [
      { type: 'text', text: 'Show the view' },
      {
        type: 'image',
        source: { type: 'url', value: 'https://example.com/map.png' },
      },
    ],
  },
] satisfies Pick<Extract<Message, { role: 'user' }>, 'content'>[])(
  'legacy rendering preserves submitted user content (%j)',
  async ({ content }) => {
    const user: Message = { id: 'user', role: 'user', content };
    const rendered = {
      ...user,
      metadata: { tanstack: { createdAt: '2026-12-07T00:00:00.000Z' } },
    };
    expect(
      (await snapshotRun([user], [rendered], true)).messages[0],
    ).toMatchObject(user);
    await expect(
      snapshotRun([user], [{ ...user, content: 'Show another view' }], true),
    ).rejects.toThrow('Snapshot changed the submitted history.');
    await expect(snapshotRun([user], [rendered], false)).rejects.toThrow(
      'Snapshot disagrees with stream history.',
    );
  },
);

test('legacy hydration can canonicalize the submitted frontend result only', async () => {
  const { call } = complete();
  const assistant: Message = {
    id: 'assistant',
    role: 'assistant',
    toolCalls: [call],
  };
  const submitted: Message = {
    id: 'result',
    role: 'tool',
    toolCallId: call.id,
    content: JSON.stringify({
      ...scope,
      runId: 'issuing-run',
      status: 'applied',
      requestId: 'plan',
      effect: 'view',
      screen: [],
    }),
  };
  const receipt = {
    status: 'applied',
    requestId: 'plan',
    expectedMutation: null,
    mutationVerified: true,
    confirmed: { command: null, receipt: null },
    workspace: { tasks: [] },
  };
  const hydrated = {
    ...submitted,
    content: JSON.stringify(receipt),
  };
  const canonical = [assistant, hydrated];
  expect(
    (await snapshotRun([assistant, submitted], canonical, true)).messages,
  ).toEqual(canonical);
  const legacy = {
    ...submitted,
    content: '{"status":"applied","requestId":"plan"}',
  };
  expect(
    (await snapshotRun([assistant, legacy], canonical, true)).messages,
  ).toEqual(canonical);
  await expect(
    snapshotRun([assistant, submitted], canonical, false),
  ).rejects.toThrow();
  await expect(snapshotRun([submitted], [hydrated], true)).rejects.toThrow(
    'Snapshot changed the submitted history.',
  );
  for (const prior of ['failed', 'unknown']) {
    const unsuccessful = {
      ...submitted,
      content: JSON.stringify({
        ...scope,
        runId: 'issuing-run',
        status: prior,
        requestId: 'plan',
      }),
    };
    expect(
      (
        await snapshotRun(
          [assistant, unsuccessful],
          [assistant, unsuccessful],
          true,
        )
      ).messages,
    ).toEqual([assistant, unsuccessful]);
    await expect(
      snapshotRun([assistant, unsuccessful], canonical, true),
    ).rejects.toThrow('Snapshot changed the submitted history.');
  }
  for (const invalid of [
    { ...receipt, requestId: 'next-plan' },
    { ...receipt, status: 'failed' },
    { ...receipt, expectedMutation: { kind: 'task.create' } },
    {
      ...receipt,
      confirmed: { command: null, receipt: { recordId: 'task', revision: 1 } },
    },
    { ...receipt, summary: 'Unexpected extra data' },
  ]) {
    await expect(
      snapshotRun(
        [assistant, submitted],
        [assistant, { ...hydrated, content: JSON.stringify(invalid) }],
        true,
      ),
    ).rejects.toThrow('Snapshot changed the submitted history.');
  }
});

test('legacy rendering keeps semantic outcome on a completed historical tool result', async () => {
  const result: Message = {
    id: 'result',
    role: 'tool',
    toolCallId: 'read',
    content: 'No tasks',
    metadata: { tanstack: { toolResultOutcome: 'denied' } },
  };
  const rendered = {
    ...result,
    metadata: {
      tanstack: { toolResultOutcome: 'denied', toolResult: { id: 'result' } },
    },
  };
  expect((await snapshotRun([result], [rendered], true)).messages).toEqual([
    rendered,
  ]);
  await expect(
    snapshotRun(
      [result],
      [
        {
          ...rendered,
          metadata: { tanstack: { toolResult: { id: 'result' } } },
        },
      ],
      true,
    ),
  ).rejects.toThrow('Snapshot changed the submitted history.');
});

test('only a host-supplied declaration can authorize legacy normalization', async () => {
  const raw = { count: '2' };
  const normalized = { count: 2 };
  const call = complete().call;
  call.function.arguments = JSON.stringify({
    intent: 'Update the count',
    expectedMutation: raw,
  });
  const assistant: Message = {
    id: 'assistant',
    role: 'assistant',
    toolCalls: [call],
  };
  const submitted: Message = {
    id: 'result',
    role: 'tool',
    toolCallId: call.id,
    content: JSON.stringify({
      ...scope,
      runId: 'issuing-run',
      status: 'applied',
      requestId: 'plan',
      effect: 'write',
      screen: [],
      evidence: { recordId: 'record' },
    }),
  };
  const evidence = {
    status: 'applied',
    requestId: 'plan',
    expectedMutation: normalized,
    mutationVerified: true,
    confirmed: {
      command: normalized,
      receipt: { recordId: 'record', revision: 1, version: 1 },
    },
    workspace: { count: 2 },
  };
  const supplied = [
    assistant,
    { ...submitted, content: JSON.stringify(evidence) },
  ];
  const normalize = (input: FrontendInput) => {
    expect(input.expectedMutation).toEqual(raw);
    return normalized;
  };
  expect(
    (await snapshotRun([assistant, submitted], supplied, true, [], normalize))
      .messages,
  ).toEqual(supplied);
  await expect(
    snapshotRun([assistant, submitted], supplied, true),
  ).rejects.toThrow('Snapshot changed the submitted history.');
  await expect(
    snapshotRun([assistant, submitted], supplied, false, [], normalize),
  ).rejects.toThrow('Snapshot disagrees with stream history.');
  const unrelated = { ...evidence, expectedMutation: { count: 3 } };
  await expect(
    snapshotRun(
      [assistant, submitted],
      [assistant, { ...submitted, content: JSON.stringify(unrelated) }],
      true,
      [],
      normalize,
    ),
  ).rejects.toThrow('Snapshot changed the submitted history.');
});

test('legacy result matching preserves error and denial through producer rendering', async () => {
  const call = {
    id: 'read',
    type: 'function' as const,
    function: { name: 'read_workspace', arguments: '{}' },
  };
  const assistant: Message = {
    id: 'assistant',
    role: 'assistant',
    toolCalls: [call],
  };
  const start = [
    {
      type: 'TOOL_CALL_START',
      toolCallId: call.id,
      parentMessageId: assistant.id,
      toolCallName: call.function.name,
    },
    { type: 'TOOL_CALL_ARGS', toolCallId: call.id, delta: '{}' },
    { type: 'TOOL_CALL_END', toolCallId: call.id },
  ];
  for (const { content, metadata, error, outcome } of [
    {
      content: 'Not approved',
      metadata: { tanstack: { toolResultOutcome: 'denied' } },
      error: 'Not approved',
      outcome: 'denied',
    },
    {
      content: '{"error":"Unavailable"}',
      metadata: { tanstack: { state: 'output-error' } },
      error: 'Unavailable',
      outcome: undefined,
    },
  ]) {
    const events = [
      ...start,
      {
        type: 'TOOL_CALL_RESULT',
        toolCallId: call.id,
        messageId: 'stream-read',
        content,
        metadata,
      },
    ];
    const rendered: Message = {
      id: 'tool-read',
      role: 'tool',
      toolCallId: call.id,
      content,
      error,
      metadata: { tanstack: { toolResult: {}, toolResultOutcome: outcome } },
    };
    expect(
      (await snapshotRun([], [assistant, rendered], true, events)).messages[1],
    ).toMatchObject({ error });
    await expect(
      snapshotRun(
        [],
        [assistant, { ...rendered, error: undefined, metadata: undefined }],
        true,
        events,
      ),
    ).rejects.toThrow('Snapshot disagrees with observed tool results.');
    await expect(
      snapshotRun(
        [],
        [
          assistant,
          {
            ...rendered,
            metadata: { tanstack: { toolResultOutcome: 'cancelled' } },
          },
        ],
        true,
        events,
      ),
    ).rejects.toThrow('Snapshot disagrees with observed tool results.');
  }
});

test('legacy structured strings follow the pinned producer without normalizing ordinary JSON', async () => {
  const call = {
    id: 'read',
    type: 'function' as const,
    function: { name: 'read_workspace', arguments: '{}' },
  };
  const assistant: Message = {
    id: 'assistant',
    role: 'assistant',
    toolCalls: [call],
  };
  const parts = [{ type: 'text', content: 'A map' }];
  const observed = JSON.stringify(parts, null, 2);
  const rendered: Message = {
    id: 'tool-read',
    role: 'tool',
    toolCallId: call.id,
    content: JSON.stringify(parts),
    metadata: { tanstack: { toolResult: { content: parts } } },
  };
  const events = [
    {
      type: 'TOOL_CALL_START',
      toolCallId: call.id,
      parentMessageId: assistant.id,
      toolCallName: call.function.name,
    },
    { type: 'TOOL_CALL_ARGS', toolCallId: call.id, delta: '{}' },
    { type: 'TOOL_CALL_END', toolCallId: call.id },
    {
      type: 'TOOL_CALL_RESULT',
      toolCallId: call.id,
      messageId: 'stream-read',
      content: observed,
    },
  ];
  expect(
    (await snapshotRun([], [assistant, rendered], true, events)).messages,
  ).toEqual([assistant, rendered]);
  await expect(
    snapshotRun([], [assistant, rendered], false, events),
  ).rejects.toThrow('Snapshot disagrees with stream history.');
  await expect(
    snapshotRun(
      [],
      [
        assistant,
        { ...rendered, content: '[{"type":"text","content":"Another map"}]' },
      ],
      true,
      events,
    ),
  ).rejects.toThrow('Snapshot disagrees with observed tool results.');
  await expect(
    snapshotRun(
      [],
      [assistant, { ...rendered, content: '{"count":2}', metadata: undefined }],
      true,
      [...events.slice(0, -1), { ...events.at(-1), content: '{ "count": 2 }' }],
    ),
  ).rejects.toThrow('Snapshot disagrees with observed tool results.');
});

test('legacy stream accepts rendered content parts from one observed server result', async () => {
  const call = {
    id: 'read',
    type: 'function' as const,
    function: { name: 'read_workspace', arguments: '{}' },
  };
  const assistant: Message = {
    id: 'assistant',
    role: 'assistant',
    toolCalls: [call],
  };
  const media = {
    type: 'image',
    source: { type: 'url', value: 'https://example.com/map.png' },
  };
  const observed = [{ type: 'text', text: 'A map' }, media];
  const rendered = [{ type: 'text', content: 'A map' }, media];
  const result: Message = {
    id: 'tool-read',
    role: 'tool',
    toolCallId: call.id,
    content: JSON.stringify(rendered),
    metadata: { tanstack: { toolResult: { content: rendered } } },
  };
  const events = [
    {
      type: 'TOOL_CALL_START',
      toolCallId: call.id,
      parentMessageId: assistant.id,
      toolCallName: call.function.name,
    },
    { type: 'TOOL_CALL_ARGS', toolCallId: call.id, delta: '{}' },
    { type: 'TOOL_CALL_END', toolCallId: call.id },
    {
      type: 'TOOL_CALL_RESULT',
      toolCallId: call.id,
      messageId: 'stream-read',
      content: observed,
    },
  ];
  const messages = [assistant, result];
  expect(
    (await snapshotRun([], messages, true, events)).pending,
  ).toBeUndefined();
  await expect(snapshotRun([], messages, false, events)).rejects.toThrow(
    'Snapshot disagrees with stream history.',
  );
  await expect(
    snapshotRun(
      [],
      [assistant, { ...result, content: JSON.stringify(rendered.slice(1)) }],
      true,
      events,
    ),
  ).rejects.toThrow('Snapshot disagrees with observed tool results.');
  await expect(
    snapshotRun(
      [],
      [
        assistant,
        {
          ...result,
          metadata: {
            tanstack: { toolResult: { content: rendered.slice(1) } },
          },
        },
      ],
      true,
      events,
    ),
  ).rejects.toThrow('Snapshot disagrees with observed tool results.');
  await expect(
    snapshotRun(
      [],
      [...messages, { ...result, id: 'extra-result' }],
      true,
      events,
    ),
  ).rejects.toThrow('Snapshot disagrees with observed tool results.');
});

test.each([
  'matched',
  'missing event',
  'missing message',
  'duplicate',
  'different content',
])(
  'legacy results reconcile one-to-one with this run: %s',
  async (scenario) => {
    const { call } = complete();
    const assistant: Message = {
      id: 'assistant',
      role: 'assistant',
      toolCalls: [call],
    };
    const result: Message = {
      id: 'rendered-result',
      role: 'tool',
      toolCallId: call.id,
      content: '{}',
    };
    const events: unknown[] = [
      {
        type: 'TOOL_CALL_START',
        toolCallId: call.id,
        toolCallName: APPLY_WORKSPACE,
      },
      {
        type: 'TOOL_CALL_ARGS',
        toolCallId: call.id,
        delta: call.function.arguments,
      },
      { type: 'TOOL_CALL_END', toolCallId: call.id },
    ];
    if (scenario !== 'missing event')
      events.push({
        type: 'TOOL_CALL_RESULT',
        toolCallId: call.id,
        messageId: 'stream-result',
        content: '{}',
      });
    const messages: Message[] = [assistant];
    if (scenario !== 'missing message')
      messages.push(
        scenario === 'different content'
          ? { ...result, content: '{"summary":"View ready"}' }
          : result,
      );
    if (scenario === 'duplicate')
      messages.push({ ...result, id: 'other-result' });
    const parsed = snapshotRun([], messages, true, events);
    if (scenario === 'matched') {
      const run = await parsed;
      expect(run.pending).toBeUndefined();
      expect(run.messages).toEqual(messages);
    } else
      await expect(parsed).rejects.toThrow(
        'Snapshot disagrees with observed tool results.',
      );
  },
);

test.each([undefined, 'parent'])(
  'a pending read keeps its issuing run and parent (%s)',
  async (parentRunId) => {
    const input: Pick<
      RunAgentInput,
      'threadId' | 'runId' | 'parentRunId' | 'messages'
    > = {
      threadId: scope.threadId,
      runId: scope.runId,
      parentRunId,
      messages: [],
    };
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    const readable = new ReadableStream<Uint8Array>({
      start: (controller) => {
        stream = controller;
      },
    });
    const parsing = readFrontendRun(
      new Response(readable, { headers: streamHeaders }),
      input,
      new AbortController().signal,
    );
    input.threadId = 'next-thread';
    input.runId = 'next-run';
    input.parentRunId = 'next-parent';
    const { call } = complete();
    stream.enqueue(
      new TextEncoder().encode(
        wireEvents([
          {
            type: 'RUN_STARTED',
            threadId: scope.threadId,
            runId: scope.runId,
            parentRunId,
          },
          {
            type: 'TOOL_CALL_START',
            toolCallId: call.id,
            toolCallName: APPLY_WORKSPACE,
          },
          {
            type: 'TOOL_CALL_ARGS',
            toolCallId: call.id,
            delta: call.function.arguments,
          },
          { type: 'TOOL_CALL_END', toolCallId: call.id },
          {
            type: 'RUN_FINISHED',
            threadId: scope.threadId,
            runId: scope.runId,
          },
        ]),
      ),
    );
    stream.close();
    const result = await parsing;
    expect(result.pending?.scope).toEqual(scope);
    expect(result.messages[0]?.id).toBe('run:assistant:1');
  },
);

test.each([false, true])(
  'assembled arguments enforce their UTF-8 budget (split: %s)',
  async (split) => {
    const prefix = '{"intent":"Show the view","expectedMutation":"';
    const suffix = '"}';
    const multibyte = '🙂';
    const padding = 'a'.repeat(96_000 - prefix.length - suffix.length - 4);
    for (const extra of ['', 'a']) {
      const parts = split
        ? [prefix + multibyte[0], multibyte[1] + padding + extra + suffix]
        : [prefix + multibyte + padding + extra + suffix];
      const events = [
        { ...scope, type: 'RUN_STARTED' },
        {
          type: 'TOOL_CALL_START',
          toolCallId: scope.toolCallId,
          toolCallName: APPLY_WORKSPACE,
        },
        ...parts.map((delta) => ({
          type: 'TOOL_CALL_ARGS',
          toolCallId: scope.toolCallId,
          delta,
        })),
        { type: 'TOOL_CALL_END', toolCallId: scope.toolCallId },
        { ...scope, type: 'RUN_FINISHED' },
      ];
      const parsing = readFrontendRun(
        new Response(wireEvents(events), { headers: streamHeaders }),
        { ...scope, messages: [] },
        new AbortController().signal,
      );
      if (extra)
        await expect(parsing).rejects.toThrow(
          'Tool arguments exceed their budget.',
        );
      else
        expect((await parsing).pending?.input.expectedMutation).toBe(
          multibyte + padding,
        );
    }
  },
);

test('an anonymous Draft 2019-09 recursive mutation requires its own resource ID', () => {
  expect(() =>
    applyWorkspaceDescriptor({
      $schema: 'https://json-schema.org/draft/2019-09/schema',
      $recursiveAnchor: true,
      type: 'object',
      properties: { child: { $recursiveRef: '#' } },
    }),
  ).toThrow('requires its own $id');
});

test('a JSON Schema consumer resolves local mutation references in the composed descriptor', () => {
  const mutation = {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $ref: '#/$defs/Command',
    $defs: {
      Command: {
        anyOf: [
          { type: 'null' },
          {
            type: 'object',
            properties: {
              kind: { const: 'create' },
              followUp: { $ref: '#' },
              marker: { const: { $ref: '#/$defs/Command' } },
            },
            required: ['kind', 'marker'],
            additionalProperties: false,
          },
        ],
      },
    },
  };
  const tool = applyWorkspaceDescriptor(mutation);
  const validate = new Ajv2020({ strict: false }).compile(tool.parameters);
  const command = { kind: 'create', marker: { $ref: '#/$defs/Command' } };
  expect(validate({ intent: 'Create', expectedMutation: null })).toBe(true);
  expect(
    validate({
      intent: 'Create',
      expectedMutation: { ...command, followUp: command },
    }),
  ).toBe(true);
  expect(
    validate({
      intent: 'Create',
      expectedMutation: {
        ...command,
        followUp: { ...command, kind: 'remove' },
      },
    }),
  ).toBe(false);
  expect(
    validate({ intent: 'Create', expectedMutation: { kind: 'remove' } }),
  ).toBe(false);
  expect(mutation.$ref).toBe('#/$defs/Command');
});

test('shared schema nodes resolve by position, including within a separate resource', () => {
  const id = Object.freeze({ $ref: '#/$defs/id' });
  const mutation = {
    type: 'object',
    $defs: { id: { type: 'string' } },
    properties: {
      from: id,
      to: id,
      nested: {
        $id: 'https://example.com/nested',
        type: 'object',
        $defs: { id: { type: 'integer' } },
        properties: { id },
        required: ['id'],
      },
      literal: { const: id },
    },
    required: ['from', 'to', 'nested', 'literal'],
  };
  const input = {
    intent: 'Move a record',
    expectedMutation: { from: 'a', to: 'b', nested: { id: 1 }, literal: id },
  };
  expect(new Ajv2020().compile(mutation)(input.expectedMutation)).toBe(true);

  const validate = new Ajv2020().compile(
    applyWorkspaceDescriptor(mutation).parameters,
  );
  expect(validate(input)).toBe(true);
  expect(
    validate({
      ...input,
      expectedMutation: { ...input.expectedMutation, to: 1 },
    }),
  ).toBe(false);
  expect(
    validate({
      ...input,
      expectedMutation: { ...input.expectedMutation, nested: { id: 'a' } },
    }),
  ).toBe(false);
  expect(
    validate({
      ...input,
      expectedMutation: { ...input.expectedMutation, literal: {} },
    }),
  ).toBe(false);
  expect(id.$ref).toBe('#/$defs/id');
});

test.each([
  'implicit parent',
  'implicit parent with later text',
  'explicit parent',
  'changed arguments',
  'changed prior history',
] as const)(
  'a snapshot reconciles with the streamed call: %s',
  async (scenario) => {
    const { call } = complete();
    const prior = {
      id: 'user',
      role: 'user' as const,
      content: 'Show the view',
    };
    const withText = scenario === 'implicit parent with later text';
    const assistant = {
      id: 'snapshot-parent',
      role: 'assistant' as const,
      ...(withText && { content: 'Opening the view.' }),
      toolCalls: [call],
    };
    const events = [
      { type: 'RUN_STARTED', threadId: scope.threadId, runId: scope.runId },
      {
        type: 'TOOL_CALL_START',
        toolCallId: call.id,
        toolCallName: call.function.name,
        ...(scenario === 'explicit parent' && {
          parentMessageId: 'stream-parent',
        }),
      },
      {
        type: 'TOOL_CALL_ARGS',
        toolCallId: call.id,
        delta: call.function.arguments,
      },
      { type: 'TOOL_CALL_END', toolCallId: call.id },
      ...(withText
        ? [
            {
              type: 'TEXT_MESSAGE_START',
              messageId: assistant.id,
              role: 'assistant',
            },
            {
              type: 'TEXT_MESSAGE_CONTENT',
              messageId: assistant.id,
              delta: assistant.content,
            },
            { type: 'TEXT_MESSAGE_END', messageId: assistant.id },
          ]
        : []),
      {
        type: 'MESSAGES_SNAPSHOT',
        messages: [
          scenario === 'changed prior history'
            ? { ...prior, content: 'Different goal' }
            : prior,
          {
            ...assistant,
            toolCalls: [
              scenario === 'changed arguments'
                ? { ...call, function: { ...call.function, arguments: '{}' } }
                : call,
            ],
          },
        ],
      },
      { type: 'RUN_FINISHED', threadId: scope.threadId, runId: scope.runId },
    ];
    const parsing = readFrontendRun(
      new Response(
        events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''),
        {
          headers: { 'content-type': 'text/event-stream' },
        },
      ),
      { ...scope, messages: [prior] },
      new AbortController().signal,
    );
    if (scenario === 'implicit parent' || withText) {
      const run = await parsing;
      expect(run.pending?.call).toEqual(call);
      expect(run.messages).toEqual([prior, assistant]);
    } else
      await expect(parsing).rejects.toThrow(
        'Snapshot disagrees with stream history.',
      );
  },
);

test('a handler claims one completed invocation synchronously and serializes an ordinary tool message', async () => {
  const lifetime = new AbortController();
  const release = Promise.withResolvers<void>();
  const seen: string[] = [];
  const apply = createFrontendToolHandler(
    scope.threadId,
    lifetime.signal,
    async (call, signal) => {
      expect(signal).toBe(lifetime.signal);
      seen.push(call.call.id);
      await release.promise;
      return {
        status: 'applied',
        requestId: 'request',
        effect: 'view',
        screen: [],
      };
    },
  );
  const result = apply(complete());
  await expect(apply(complete('other'))).rejects.toThrow('not available');
  release.resolve();
  const message = await result;
  expect(message).toMatchObject({ role: 'tool', toolCallId: 'call' });
  expect(
    FrontendResultSchema.parse(JSON.parse(String(message.content))),
  ).toEqual({
    ...scope,
    requestId: 'request',
    status: 'applied',
    effect: 'view',
    screen: [],
  });
  await expect(apply(complete())).rejects.toThrow('not available');
  expect(seen).toEqual(['call']);
  expect(applyWorkspaceDescriptor().parameters).toMatchObject({
    properties: { expectedMutation: { type: 'null' } },
  });
});

test('executor-owned edits cannot change the issuing scope of its result', async () => {
  const handle = createFrontendToolHandler(
    scope.threadId,
    new AbortController().signal,
    async (call) => {
      call.scope.threadId = 'next-thread';
      call.scope.runId = 'next-run';
      call.scope.toolCallId = 'next-call';
      return {
        status: 'applied',
        effect: 'view',
        requestId: 'request',
        screen: [],
      };
    },
  );
  const result = await handle(complete());
  expect(result.toolCallId).toBe(scope.toolCallId);
  expect(
    FrontendResultSchema.parse(JSON.parse(String(result.content))),
  ).toMatchObject(scope);
  await expect(handle(complete())).rejects.toThrow('not available');
});

test('capacity counts only admitted calls for the lifetime, including failed and active work', async () => {
  const release = Promise.withResolvers<void>();
  let admitted = 0;
  const handle = createFrontendToolHandler(
    scope.threadId,
    new AbortController().signal,
    async ({ scope }) => {
      admitted++;
      if (scope.toolCallId === 'failed') throw new Error('Execution failed.');
      if (scope.toolCallId === 'last') await release.promise;
      return {
        status: 'applied',
        effect: 'view',
        requestId: 'request',
        screen: [],
      };
    },
  );

  expect(handle.remainingCapacity).toBe(200);
  expect(Reflect.set(handle, 'remainingCapacity', 500)).toBe(false);
  await expect(handle(complete('failed'))).rejects.toThrow('Execution failed.');
  await expect(handle(complete('failed'))).rejects.toThrow('not available');
  expect(handle.remainingCapacity).toBe(199);
  for (let index = 0; index < 198; index++)
    await handle(complete(`view-${index}`));
  expect(handle.remainingCapacity).toBe(1);
  const last = handle(complete('last'));
  expect(handle.remainingCapacity).toBe(0);
  await expect(handle(complete('busy'))).rejects.toThrow('not available');
  release.resolve();
  expect((await last).toolCallId).toBe('last');
  await expect(handle(complete('last'))).rejects.toThrow('not available');
  await expect(handle(complete('exhausted'))).rejects.toMatchObject({
    name: 'FrontendToolCapacityError',
  });
  expect(handle.remainingCapacity).toBe(0);
  expect(admitted).toBe(200);
});

test('lifetime retirement suppresses a delayed browser tool result', async () => {
  const lifetime = new AbortController();
  const release = Promise.withResolvers<void>();
  const apply = createFrontendToolHandler(
    scope.threadId,
    lifetime.signal,
    async () => {
      await release.promise;
      return { status: 'unknown' };
    },
  );
  const result = apply(complete());
  lifetime.abort();
  release.resolve();
  await expect(result).rejects.toThrow();
});

test.each(['late', 'resolved', 'snapshot disagreement'] as const)(
  'bounded run parsing handles %s frames before releasing a call',
  async (scenario) => {
    const scope = { threadId: 'thread', runId: 'run' };
    const events: unknown[] = [
      { ...scope, type: 'RUN_STARTED' },
      {
        type: 'TOOL_CALL_START',
        toolCallId: 'read',
        toolCallName: 'read_workspace',
        parentMessageId: 'assistant',
      },
      { type: 'TOOL_CALL_ARGS', toolCallId: 'read', delta: '{}' },
      { type: 'TOOL_CALL_END', toolCallId: 'read' },
      {
        type: 'TOOL_CALL_RESULT',
        toolCallId: 'read',
        messageId: 'read-result',
        content: '{}',
      },
    ];
    if (scenario === 'snapshot disagreement')
      events.push({ type: 'MESSAGES_SNAPSHOT', messages: [] });
    events.push({ ...scope, type: 'RUN_FINISHED' });
    if (scenario === 'late')
      events.push({ type: 'CUSTOM', name: 'late', value: null });
    const parsing = readFrontendRun(
      new Response(
        events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''),
        {
          headers: { 'content-type': 'text/event-stream' },
        },
      ),
      { ...scope, messages: [] },
      new AbortController().signal,
    );
    if (scenario === 'resolved') {
      const run = await parsing;
      expect(run.pending).toBeUndefined();
      expect(run.messages).toMatchObject([
        { role: 'assistant' },
        { role: 'tool', toolCallId: 'read' },
      ]);
    } else await expect(parsing).rejects.toThrow();
  },
);
