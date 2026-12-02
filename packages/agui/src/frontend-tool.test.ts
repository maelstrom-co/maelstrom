import { expect, test } from 'bun:test';

import {
  APPLY_WORKSPACE,
  applyWorkspaceDescriptor,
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
