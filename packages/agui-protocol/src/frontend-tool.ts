import type { Message, RunAgentInput, Tool, ToolCall } from '@ag-ui/core';
import { EventSchemas } from '@ag-ui/core/schemas';
import { type JsonValue, JsonValueSchema } from '@maelstrom-co/protocol';
import { z } from 'zod';

/** Standard AG-UI name of the Maelstrom frontend tool. */
export const APPLY_WORKSPACE = 'apply_workspace';
/** Maximum UTF-8 bytes of one encoded tool argument object. */
export const MAX_FRONTEND_ARGUMENT_BYTES = 96_000;
const encoder = new TextEncoder();
const id = z.string().min(1).max(256);
const intent = z.string().trim().min(1).max(8_000);
const bounded = (value: unknown, limit: number) =>
  encoder.encode(JSON.stringify(value)).byteLength <= limit;

/** Validates the neutral command envelope; applications must validate their command schema too. */
export const FrontendInputSchema: z.ZodType<FrontendInput> = z
  .object({ intent, expectedMutation: JsonValueSchema })
  .strict()
  .refine((value) => bounded(value, MAX_FRONTEND_ARGUMENT_BYTES));

const mutationPointer = '#/properties/expectedMutation';
const schemaMaps = [
  'properties',
  'patternProperties',
  'dependentSchemas',
  'dependencies',
  '$defs',
  'definitions',
];
const subschemas = [
  'additionalProperties',
  'unevaluatedProperties',
  'propertyNames',
  'items',
  'additionalItems',
  'prefixItems',
  'unevaluatedItems',
  'contains',
  'allOf',
  'anyOf',
  'oneOf',
  'not',
  'if',
  'then',
  'else',
  'contentSchema',
];

function rebaseMutationPointers(schema: unknown, draft2019: boolean): void {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return;
  const node = schema as Record<string, unknown>;
  if (typeof node.$id === 'string') return;
  if (
    draft2019 &&
    (typeof node.$recursiveRef === 'string' || node.$recursiveAnchor === true)
  ) {
    throw new Error(
      'A recursive Draft 2019-09 mutation schema requires its own $id resource.',
    );
  }
  // Only schema positions can contain reference keywords. Values in examples,
  // defaults and const must keep their original JSON.
  for (const key of ['$ref', '$dynamicRef', '$recursiveRef']) {
    const ref = node[key];
    if (typeof ref !== 'string') continue;
    const fragment = ref.replace(/^#%2f/i, '#/');
    if (fragment === '' || fragment === '#' || fragment.startsWith('#/'))
      node[key] = mutationPointer + fragment.slice(1);
  }
  for (const key of schemaMaps) {
    const map = node[key];
    if (map && typeof map === 'object')
      for (const child of Object.values(map))
        rebaseMutationPointers(child, draft2019);
  }
  for (const key of subschemas) {
    const child = node[key];
    if (Array.isArray(child)) {
      for (const entry of child) rebaseMutationPointers(entry, draft2019);
    } else rebaseMutationPointers(child, draft2019);
  }
}

/**
 * Creates an AG-UI descriptor from the application's bounded mutation JSON Schema.
 * A recursive Draft 2019-09 mutation schema must declare its own `$id` resource.
 */
export function applyWorkspaceDescriptor(
  mutationSchema: object = { type: 'null' },
  description = 'Arrange the workspace or apply one declared record mutation. Wait for its result before requesting dependent work.',
): Tool {
  // Each occurrence on the wire has its own reference scope, even when the
  // caller reuses the same object at several schema or literal positions.
  const mutation = JSON.parse(JSON.stringify(mutationSchema)) as Record<
    string,
    unknown
  >;
  const dialect = mutation.$schema;
  if (typeof mutation.$id !== 'string') delete mutation.$schema;
  rebaseMutationPointers(
    mutation,
    typeof dialect === 'string' &&
      /^https?:\/\/json-schema\.org\/draft\/2019-09\/schema#?$/.test(dialect),
  );
  return {
    name: APPLY_WORKSPACE,
    description,
    parameters: {
      ...(typeof dialect === 'string' && { $schema: dialect }),
      type: 'object',
      properties: {
        intent: {
          type: 'string',
          minLength: 1,
          maxLength: 8_000,
          pattern: '\\S',
        },
        expectedMutation: mutation,
      },
      required: ['intent', 'expectedMutation'],
      additionalProperties: false,
    },
  };
}

/** Identifies the original, issuing run and frontend call. */
export const FrontendCallScopeSchema = z.object({
  threadId: id,
  runId: id,
  toolCallId: id,
});
const request = FrontendCallScopeSchema.extend({ requestId: id });
const screen = z
  .array(z.object({ instanceId: id, vesselId: id, variant: id }).strict())
  .max(256);
const evidence: z.ZodType<Readonly<Record<string, JsonValue>>> = z
  .record(z.string(), JsonValueSchema)
  .refine((value) => bounded(value, 2_000));
const result = z.union([
  request
    .extend({ status: z.literal('applied'), screen, effect: z.literal('view') })
    .strict(),
  request
    .extend({
      status: z.literal('applied'),
      screen,
      effect: z.literal('write'),
      evidence,
    })
    .strict(),
  FrontendCallScopeSchema.extend({
    status: z.enum(['failed', 'unknown']),
    requestId: id.optional(),
    reason: z.enum(['refused', 'not_submitted', 'unconfirmed']).optional(),
  }).strict(),
]);

/** Validates a serialized operation result. Validation does not authenticate write evidence. */
export const FrontendResultSchema: z.ZodType<FrontendResult> = result;
/** Checked input to one browser-side invocation. */
export interface FrontendInput {
  /** The user-facing request for the workspace. */
  intent: string;
  /** The proposed application command, or null if it must not write. */
  expectedMutation: JsonValue;
}
/** The operation's own settlement; write evidence needs a trusted authority. */
export type FrontendResult =
  | (z.infer<typeof request> & {
      /** The screen acknowledged application of this request. */
      status: 'applied';
      /** The accepted visible screen projection. */
      screen: z.infer<typeof screen>;
    } & (
        | { /** The result carries a screen observation. */ effect: 'view' }
        | {
            /** An application authority also confirmed a persisted effect. */
            effect: 'write';
            /** Bounded application-owned facts, trusted only on its authenticated channel. */
            evidence: Readonly<Record<string, JsonValue>>;
          }
      ))
  | z.infer<(typeof result)['options'][2]>;

/** A complete top-level invocation with original AG-UI arguments and scope. */
export interface CompletedFrontendCall {
  /** Issuing thread, run and tool call IDs. */
  readonly scope: z.infer<typeof FrontendCallScopeSchema>;
  /** Original assistant call as it appears in the next input history. */
  readonly call: ToolCall;
  /** Validated neutral command envelope. */
  readonly input: FrontendInput;
}

/** Parses a completed tool call's bounded JSON arguments. */
export function parseFrontendCall(
  scope: CompletedFrontendCall['scope'],
  call: ToolCall,
): CompletedFrontendCall {
  const identity = FrontendCallScopeSchema.parse(scope);
  if (
    identity.toolCallId !== call.id ||
    call.function.name !== APPLY_WORKSPACE ||
    encoder.encode(call.function.arguments).byteLength >
      MAX_FRONTEND_ARGUMENT_BYTES
  )
    throw new Error('Unsupported frontend tool call.');
  return {
    scope: identity,
    call: structuredClone(call),
    input: FrontendInputSchema.parse(JSON.parse(call.function.arguments)),
  };
}

/** One finite, successfully completed AG-UI stream and its continuation data. */
export interface FrontendRun {
  /** Validated standard events, in wire order. */
  readonly events: readonly z.infer<typeof EventSchemas>[];
  /** Canonical input history plus this run's messages. */
  readonly messages: Message[];
  /** The one unanswered top-level call, when present. */
  readonly pending?: CompletedFrontendCall;
  /** Top-level calls started in this run, including server-resolved calls. */
  readonly callIds: readonly string[];
  /** Plain assistant text from this run. */
  readonly text: string;
  /** Optional host-specific terminal result. */
  readonly result?: unknown;
}

type RunEvent = z.infer<typeof EventSchemas>;
interface CallState {
  call: ToolCall;
  parent?: string;
  inferredParent: string;
  ended: boolean;
  resolved: boolean;
}

/** Reads a finite SSE response, validating the run before releasing a pending call. */
export async function readFrontendRun(
  response: Response,
  input: Pick<RunAgentInput, 'threadId' | 'runId' | 'parentRunId' | 'messages'>,
  signal: AbortSignal,
  options: {
    /** Allow a same-host TanStack transcript and its canonical tool hydration. */
    legacySnapshot?: boolean;
    /**
     * Validate and normalize the submitted tool declaration using the host's
     * application schema. Used only for canonical applied legacy receipts.
     * Receives the original parsed call input, never the replacement snapshot.
     * By default the receipt must match the original declaration exactly.
     */
    normalizeLegacyDeclaration?: (input: FrontendInput) => JsonValue;
  } = {},
): Promise<FrontendRun> {
  if (
    !response.ok ||
    !response.body ||
    response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !==
      'text/event-stream'
  )
    throw new Error('Expected an AG-UI event stream.');
  const threadId = id.parse(input.threadId);
  const runId = id.parse(input.runId);
  const parentRunId = id.optional().parse(input.parentRunId);
  const { legacySnapshot, normalizeLegacyDeclaration } = options;
  const submitted = legacySnapshot
    ? structuredClone(input.messages)
    : input.messages;
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const events: RunEvent[] = [];
  const calls = new Map<string, CallState>();
  const priorIds = new Set(submitted.map((message) => message.id));
  const priorCalls = new Set(
    submitted.flatMap((message) =>
      message.role === 'assistant'
        ? (message.toolCalls ?? []).map((call) => call.id)
        : [],
    ),
  );
  const generated = new Map<string, Extract<Message, { role: 'assistant' }>>();
  const output: Message[] = [];
  const openText = new Set<string>();
  const text: string[] = [];
  let implicitParent: string | undefined;
  let implicitParentCount = 0;
  let latestAssistant: string | undefined;
  let terminal: Extract<RunEvent, { type: 'RUN_FINISHED' }> | undefined;
  let snapshot: Message[] | undefined;
  let bytes = 0;
  let line = '';
  let skipLF = false;
  let data: string[] = [];

  function assistant(messageId: string) {
    id.parse(messageId);
    if (priorIds.has(messageId))
      throw new Error('Historical message cannot be reopened.');
    let message = generated.get(messageId);
    if (!message) {
      if (output.some(({ id }) => id === messageId))
        throw new Error('Duplicate message ID.');
      message = { id: messageId, role: 'assistant' };
      generated.set(messageId, message);
      output.push(message);
    }
    return message;
  }

  function consume(event: RunEvent) {
    if (events.length >= 4_096 || terminal || event.type === 'RUN_ERROR')
      throw new Error('Invalid or incomplete AG-UI run.');
    if (events.length === 0 || event.type === 'RUN_STARTED') {
      if (
        events.length ||
        event.type !== 'RUN_STARTED' ||
        event.threadId !== threadId ||
        event.runId !== runId ||
        (event.parentRunId !== undefined &&
          event.parentRunId !== parentRunId) ||
        event.subagentRunId
      )
        throw new Error('Unmatched AG-UI run start.');
      events.push(event);
      return;
    }
    events.push(event);
    if (event.subagentRunId) {
      if (
        event.type === 'RUN_FINISHED' ||
        event.type.startsWith('TOOL_CALL') ||
        event.type === 'MESSAGES_SNAPSHOT'
      )
        throw new Error('Unsupported subagent tool or run frame.');
      return;
    }
    switch (event.type) {
      case 'RUN_FINISHED':
        if (
          event.threadId !== threadId ||
          event.runId !== runId ||
          (event.outcome && event.outcome.type !== 'success') ||
          openText.size ||
          [...calls.values()].some(({ ended }) => !ended)
        )
          throw new Error('Unmatched or incomplete AG-UI run finish.');
        terminal = event;
        break;
      case 'TEXT_MESSAGE_START':
        if (
          (event.role && event.role !== 'assistant') ||
          openText.has(event.messageId) ||
          generated.get(event.messageId)?.content !== undefined
        )
          throw new Error('Invalid assistant message start.');
        assistant(event.messageId).content = '';
        latestAssistant = event.messageId;
        openText.add(event.messageId);
        break;
      case 'TEXT_MESSAGE_CONTENT':
        if (!openText.has(event.messageId))
          throw new Error('Unmatched assistant text.');
        assistant(event.messageId).content += event.delta;
        text.push(event.delta);
        break;
      case 'TEXT_MESSAGE_END':
        if (!openText.delete(event.messageId))
          throw new Error('Unmatched assistant message end.');
        break;
      case 'TOOL_CALL_START': {
        id.parse(event.toolCallId);
        id.parse(event.toolCallName);
        if (
          calls.has(event.toolCallId) ||
          priorCalls.has(event.toolCallId) ||
          calls.size >= 64
        )
          throw new Error('Duplicate or excessive tool calls.');
        let parent = event.parentMessageId ?? latestAssistant;
        if (!parent) {
          if (!implicitParent) {
            const suffix = `:assistant:${++implicitParentCount}`;
            implicitParent = runId.slice(0, 256 - suffix.length) + suffix;
          }
          parent = implicitParent;
        }
        assistant(parent);
        const call: ToolCall = {
          id: event.toolCallId,
          type: 'function',
          function: { name: event.toolCallName, arguments: '' },
        };
        calls.set(call.id, {
          call,
          parent: event.parentMessageId,
          inferredParent: parent,
          ended: false,
          resolved: false,
        });
        (assistant(parent).toolCalls ??= []).push(call);
        break;
      }
      case 'TOOL_CALL_ARGS': {
        const state = calls.get(event.toolCallId);
        if (!state || state.ended) throw new Error('Unmatched tool arguments.');
        // UTF-16 length is a lower bound on UTF-8 bytes, even when a delta
        // ends halfway through a surrogate pair.
        if (
          state.call.function.arguments.length + event.delta.length >
          MAX_FRONTEND_ARGUMENT_BYTES
        )
          throw new Error('Tool arguments exceed their budget.');
        state.call.function.arguments += event.delta;
        break;
      }
      case 'TOOL_CALL_END': {
        const state = calls.get(event.toolCallId);
        if (!state || state.ended) throw new Error('Unmatched tool end.');
        if (
          encoder.encode(state.call.function.arguments).byteLength >
          MAX_FRONTEND_ARGUMENT_BYTES
        )
          throw new Error('Tool arguments exceed their budget.');
        state.ended = true;
        break;
      }
      case 'TOOL_CALL_RESULT': {
        const state = calls.get(event.toolCallId);
        if (
          !state ||
          !state.ended ||
          state.resolved ||
          (state.call.function.name === APPLY_WORKSPACE && !legacySnapshot)
        )
          throw new Error('Unmatched or unsupported tool result.');
        id.parse(event.messageId);
        if (
          priorIds.has(event.messageId) ||
          output.some(({ id }) => id === event.messageId)
        )
          throw new Error('Duplicate tool message.');
        state.resolved = true;
        output.push({
          id: event.messageId,
          role: 'tool',
          toolCallId: event.toolCallId,
          content: event.content,
          ...(legacySnapshot && legacyToolOutcome(event)),
        });
        latestAssistant = undefined;
        implicitParent = undefined;
        break;
      }
      case 'MESSAGES_SNAPSHOT':
        if (snapshot) throw new Error('Duplicate message snapshot.');
        snapshot = event.messages;
        break;
      case 'TOOL_CALL_CHUNK':
      case 'TEXT_MESSAGE_CHUNK':
        throw new Error('Use explicit AG-UI message and tool boundaries.');
    }
  }

  function endLine() {
    if (line === '') {
      if (data.length) {
        const payload = data.join('\n');
        if (payload !== '[DONE]' || !legacySnapshot || !terminal)
          consume(EventSchemas.parse(JSON.parse(payload)));
        data = [];
      }
    } else if (line === 'data' || line.startsWith('data:')) {
      data.push(line.slice(5).replace(/^ /, ''));
    }
    line = '';
  }
  function feed(text: string) {
    for (const character of text) {
      if (skipLF && character === '\n') {
        skipLF = false;
        continue;
      }
      skipLF = character === '\r';
      if (character === '\r' || character === '\n') endLine();
      else line += character;
    }
  }
  const abort = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal.addEventListener('abort', abort, { once: true });
  try {
    while (true) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 2_000_000)
        throw new Error('AG-UI stream exceeds its byte budget.');
      feed(decoder.decode(value, { stream: true }));
    }
    signal.throwIfAborted();
    feed(decoder.decode());
    if (!terminal || data.length || line)
      throw new Error('Truncated AG-UI run.');
    const pending = [...calls.values()].filter(({ resolved }) => !resolved);
    const named =
      terminal.outcome?.type === 'success'
        ? terminal.outcome.pendingToolCallIds
        : undefined;
    if (
      pending.length > 1 ||
      (named?.length &&
        JSON.stringify(named) !==
          JSON.stringify(pending.map(({ call }) => call.id)))
    )
      throw new Error('Conflicting or concurrent frontend tool calls.');
    const [entry] = pending;
    const messages = snapshot
      ? reconcileSnapshot(
          submitted,
          output,
          snapshot,
          calls,
          events,
          legacySnapshot === true,
          { threadId, parentRunId, normalizeLegacyDeclaration },
        )
      : [...submitted, ...output];
    if (!bounded(messages, 400_000))
      throw new Error('AG-UI history exceeds its budget.');
    return {
      events,
      messages,
      callIds: [...calls.keys()],
      text: text.join(''),
      result: terminal.result,
      pending:
        entry &&
        parseFrontendCall(
          {
            threadId,
            runId,
            toolCallId: entry.call.id,
          },
          entry.call,
        ),
    };
  } finally {
    signal.removeEventListener('abort', abort);
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

type LegacySnapshotContext = {
  threadId: string;
  parentRunId?: string;
  normalizeLegacyDeclaration?: (input: FrontendInput) => JsonValue;
};

function reconcileSnapshot(
  input: Message[],
  output: Message[],
  snapshot: Message[],
  calls: Map<string, CallState>,
  events: RunEvent[],
  legacy: boolean,
  scope: LegacySnapshotContext,
) {
  if (!legacy) {
    const snapshotParents = new Map<string, string>();
    for (const message of snapshot.slice(input.length)) {
      id.parse(message.id);
      if (message.role === 'assistant')
        for (const call of message.toolCalls ?? [])
          snapshotParents.set(call.id, message.id);
    }
    const canonical = [...input];
    const streamed = new Map(output.map((message) => [message.id, message]));
    const assistants = new Map<
      string,
      Extract<Message, { role: 'assistant' }>
    >();
    function assistant(messageId: string) {
      let message = assistants.get(messageId);
      if (!message) {
        message = { id: messageId, role: 'assistant' };
        assistants.set(messageId, message);
        canonical.push(message);
      }
      return message;
    }
    for (const event of events) {
      if (event.subagentRunId) continue;
      if (event.type === 'TEXT_MESSAGE_START') {
        const message = streamed.get(event.messageId);
        if (message?.role === 'assistant')
          assistant(message.id).content = message.content;
      } else if (event.type === 'TOOL_CALL_START') {
        const state = calls.get(event.toolCallId);
        if (state) {
          const parent =
            state.parent ??
            snapshotParents.get(state.call.id) ??
            state.inferredParent;
          (assistant(parent).toolCalls ??= []).push(state.call);
        }
      } else if (event.type === 'TOOL_CALL_RESULT') {
        const message = streamed.get(event.messageId);
        if (message?.role === 'tool') canonical.push(message);
      }
    }
    if (new Set(canonical.map(({ id }) => id)).size !== canonical.length)
      throw new Error('Duplicate snapshot message.');
    if (!sameFrontendJson(canonical, snapshot))
      throw new Error('Snapshot disagrees with stream history.');
    return canonical;
  }
  for (const [index, prior] of input.entries()) {
    const next = snapshot[index];
    if (
      !next ||
      !sameFrontendJson(
        comparableLegacyMessage(prior),
        comparableLegacyMessage(
          index === input.length - 1 &&
            prior.role === 'tool' &&
            next.role === 'tool' &&
            isCanonicalApplication(prior, next, input, scope)
            ? { ...next, content: prior.content }
            : next,
        ),
      )
    )
      throw new Error('Snapshot changed the submitted history.');
  }
  const seen = new Set<string>();
  const messageIds = new Set(input.map(({ id }) => id));
  const observed = new Map(
    output.flatMap((message) =>
      message.role === 'tool' ? [[message.toolCallId, message] as const] : [],
    ),
  );
  const submittedCalls = new Set(
    input.flatMap((message) =>
      message.role === 'assistant'
        ? (message.toolCalls ?? []).map(({ id }) => id)
        : [],
    ),
  );
  for (const message of input) {
    if (message.role === 'tool') submittedCalls.delete(message.toolCallId);
  }
  const suffix = snapshot.slice(input.length);
  for (const message of suffix) {
    id.parse(message.id);
    if (messageIds.has(message.id))
      throw new Error('Duplicate snapshot message.');
    messageIds.add(message.id);
    if (message.role === 'tool') {
      if (
        !calls.has(message.toolCallId) &&
        submittedCalls.delete(message.toolCallId)
      )
        continue;
      const result = observed.get(message.toolCallId);
      if (!result || !matchesLegacyToolResult(result, message))
        throw new Error('Snapshot disagrees with observed tool results.');
      observed.delete(message.toolCallId);
      continue;
    }
    if (message.role !== 'assistant') continue;
    for (const call of message.toolCalls ?? []) {
      const state = calls.get(call.id);
      if (
        !state ||
        seen.has(call.id) ||
        (state.parent && state.parent !== message.id) ||
        state.call.function.name !== call.function.name ||
        !sameFrontendJson(
          JSON.parse(state.call.function.arguments || '{}'),
          JSON.parse(call.function.arguments || '{}'),
        )
      )
        throw new Error('Snapshot disagrees with observed tool call.');
      seen.add(call.id);
    }
  }
  if ([...calls].some(([id, state]) => !state.resolved && !seen.has(id)))
    throw new Error('Snapshot omitted an unanswered call.');
  if (observed.size)
    throw new Error('Snapshot disagrees with observed tool results.');
  return snapshot;
}

const legacyApplied = z
  .object({ status: z.literal('applied'), requestId: id })
  .strict();
const canonicalApplication = legacyApplied
  .extend({
    expectedMutation: JsonValueSchema,
    mutationVerified: z.boolean(),
    confirmed: z
      .object({
        command: z.record(z.string(), JsonValueSchema).nullable(),
        receipt: z
          .object({
            recordId: z.string().min(1),
            revision: z.number().int().positive(),
            version: z.number().int().positive().optional(),
            deleted: z.literal(true).optional(),
          })
          .strict()
          .nullable(),
        message: z.string().optional(),
      })
      .strict(),
    workspace: z.record(z.string(), JsonValueSchema),
  })
  .strict();

type ToolResultMessage = Extract<Message, { role: 'tool' }>;

function decodeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function isCanonicalApplication(
  prior: ToolResultMessage,
  next: ToolResultMessage,
  input: Message[],
  { threadId, parentRunId, normalizeLegacyDeclaration }: LegacySnapshotContext,
): boolean {
  if (
    !parentRunId ||
    typeof prior.content !== 'string' ||
    typeof next.content !== 'string' ||
    prior.content === next.content
  )
    return false;
  const submitted = decodeJson(prior.content);
  const standard = FrontendResultSchema.safeParse(submitted);
  const original = standard.success
    ? standard
    : legacyApplied.safeParse(submitted);
  if (!original.success || original.data.status !== 'applied') return false;
  if (
    standard.success &&
    (standard.data.threadId !== threadId ||
      standard.data.runId !== parentRunId ||
      standard.data.toolCallId !== prior.toolCallId)
  )
    return false;
  const canonical = canonicalApplication.safeParse(decodeJson(next.content));
  if (
    !canonical.success ||
    canonical.data.requestId !== original.data.requestId
  )
    return false;
  const call = input
    .flatMap((message) =>
      message.role === 'assistant' ? (message.toolCalls ?? []) : [],
    )
    .find(
      ({ id, function: definition }) =>
        id === prior.toolCallId && definition.name === APPLY_WORKSPACE,
    );
  if (!call) return false;
  const declaration = FrontendInputSchema.safeParse(
    decodeJson(call.function.arguments),
  );
  if (!declaration.success) return false;
  const trustedMutation = normalizeLegacyDeclaration
    ? normalizeLegacyDeclaration(declaration.data)
    : declaration.data.expectedMutation;
  const { expectedMutation, confirmed, mutationVerified } = canonical.data;
  // The trusted host replaces an applied result with the declaration and its
  // own confirmed evidence. A failed or unknown report is never rewritten.
  return (
    sameFrontendJson(expectedMutation, trustedMutation) &&
    Boolean(confirmed.command) === Boolean(confirmed.receipt) &&
    mutationVerified === sameFrontendJson(expectedMutation, confirmed.command)
  );
}

function legacyToolOutcome(
  event: Extract<RunEvent, { type: 'TOOL_CALL_RESULT' }>,
) {
  const metadata = event.metadata?.tanstack;
  const value = metadata?.toolResultOutcome;
  const outcome =
    value === 'cancelled' || value === 'denied' ? value : undefined;
  if (
    !outcome &&
    metadata?.state !== 'output-error' &&
    event.state !== 'output-error'
  )
    return {};
  const decoded =
    typeof event.content === 'string'
      ? decodeJson(event.content)
      : event.content;
  const output = decoded === undefined ? event.content : decoded;
  const declared = jsonRecord(output)?.error;
  const error =
    typeof declared === 'string'
      ? declared
      : typeof output === 'string'
        ? output
        : 'Tool execution failed';
  if (!error && !outcome)
    throw new Error('Tool result has no observable error.');
  return {
    ...(error && { error }),
    ...(outcome && { metadata: { tanstack: { toolResultOutcome: outcome } } }),
  };
}

function jsonRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function isLegacyContentPart(value: unknown): boolean {
  const part = jsonRecord(value);
  if (part?.type === 'text') return typeof part.content === 'string';
  if (
    part?.type !== 'image' &&
    part?.type !== 'audio' &&
    part?.type !== 'video' &&
    part?.type !== 'document'
  )
    return false;
  const source = jsonRecord(part.source);
  if (typeof source?.value !== 'string') return false;
  switch (source.type) {
    case 'url':
      return true;
    case 'data':
      return typeof source.mimeType === 'string';
    case 'file':
      return (
        source.value.length > 0 &&
        (source.provider === undefined || typeof source.provider === 'string')
      );
    default:
      return false;
  }
}

function legacyToolParts(
  content: ToolResultMessage['content'],
): unknown[] | undefined {
  // TanStack keeps recognized parts, but translates AG-UI text parts from
  // `text` to `content` before writing the snapshot's structured tool row.
  const decoded = typeof content === 'string' ? decodeJson(content) : content;
  if (
    Array.isArray(decoded) &&
    decoded.length &&
    decoded.every(isLegacyContentPart)
  )
    return decoded;
  if (Array.isArray(content)) {
    return content.map((part) => {
      if (part.type !== 'text') return part;
      const { text, ...rest } = part;
      return { ...rest, content: text };
    });
  }
  return undefined;
}

function matchesLegacyToolResult(
  observed: ToolResultMessage,
  snapshot: ToolResultMessage,
): boolean {
  const metadata = snapshot.metadata?.tanstack;
  if (
    observed.error !== snapshot.error ||
    observed.metadata?.tanstack?.toolResultOutcome !==
      metadata?.toolResultOutcome
  )
    return false;
  const rendered = legacyToolParts(observed.content);
  const renderedMetadata = metadata?.toolResult?.content;
  if (
    renderedMetadata !== undefined &&
    !sameFrontendJson(rendered, renderedMetadata)
  )
    return false;
  return (
    sameFrontendJson(observed.content, snapshot.content) ||
    (rendered !== undefined &&
      typeof snapshot.content === 'string' &&
      sameFrontendJson(rendered, decodeJson(snapshot.content)))
  );
}

function comparableLegacyMessage(message: Message) {
  const { metadata, ...fields } = message;
  const { tanstack, ...otherMetadata } = metadata ?? {};
  if (tanstack && typeof tanstack === 'object' && !Array.isArray(tanstack)) {
    const extensions = { ...tanstack };
    delete extensions.createdAt;
    delete extensions.uiResources;
    delete extensions.toolCallMetadata;
    const toolResult = extensions.toolResult;
    if (
      message.role === 'tool' &&
      toolResult &&
      typeof toolResult === 'object' &&
      !Array.isArray(toolResult)
    ) {
      const { id: _id, createdAt: _createdAt, ...result } = toolResult;
      if (Object.keys(result).length) extensions.toolResult = result;
      else delete extensions.toolResult;
    }
    if (Object.keys(extensions).length) otherMetadata.tanstack = extensions;
  } else if (tanstack !== undefined) otherMetadata.tanstack = tanstack;
  return {
    ...fields,
    ...(Object.keys(otherMetadata).length && { metadata: otherMetadata }),
  };
}

/** Compares JSON independent of object property order; arrays keep their order. */
export function sameFrontendJson(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (
    !left ||
    !right ||
    typeof left !== 'object' ||
    typeof right !== 'object' ||
    Array.isArray(left) !== Array.isArray(right)
  )
    return false;
  const a = left as Record<string, unknown>;
  const b = right as Record<string, unknown>;
  const keys = Object.keys(a).filter((key) => a[key] !== undefined);
  return (
    keys.length ===
      Object.keys(b).filter((key) => b[key] !== undefined).length &&
    keys.every(
      (key) => Object.hasOwn(b, key) && sameFrontendJson(a[key], b[key]),
    )
  );
}
