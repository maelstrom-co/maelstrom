import { EventType, type Event, type RunAgentInput } from '@ag-ui/core';
import { EventSchemas, RunAgentInputSchema } from '@ag-ui/core/schemas';
import {
  APPLY_WORKSPACE,
  FrontendResultSchema,
} from '@maelstrom-co/agui-protocol';

export const journalWorkload = {
  view: 'Show Journal 旅',
  createIntent: 'Create Journal 旅',
  goal: 'Create Journal 旅 on 2026-11-09 and append 旅',
  create: { kind: 'journal.create', title: '旅', date: '2026-11-09' },
  text: '旅',
  viewReply: 'The Journal is visible.',
  dependentReply: 'The entry and its note are saved.',
  unknownReply: 'Inspect the entry before continuing.',
} as const;

export type HostScenario =
  | 'view'
  | 'dependent'
  | 'refused'
  | 'unknown'
  | 'retry-unknown'
  | 'bad-pending'
  | 'duplicate'
  | 'concurrent'
  | 'incomplete'
  | 'subagent'
  | 'oversized'
  | 'late';

interface CommandSchema {
  type?: string;
  required?: string[];
  properties?: Record<string, { const?: string }>;
}

export function independentHost(scenario: HostScenario, credential: string) {
  const received: RunAgentInput[] = [];
  const arrivals: RunAgentInput[] = [];
  const emitted: { runId: string; callId?: string }[] = [];
  const headerNames: string[][] = [];
  const waiting = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let pending:
    | {
        threadId: string;
        runId: string;
        toolCallId: string;
        messageId: string;
        args: string;
      }
    | undefined;
  let recordId: string | undefined;
  const seen = new Set<string>();
  const post = async (request: Request) => {
    if (request.headers.get('authorization') !== `Bearer ${credential}`)
      return new Response(null, { status: 401 });
    headerNames.push([...request.headers.keys()]);
    const input = RunAgentInputSchema.parse(await request.json());
    arrivals.push(input);
    if (seen.has(input.runId)) return new Response(null, { status: 409 });
    seen.add(input.runId);
    const descriptor = input.tools.find(
      (tool) => tool.name === APPLY_WORKSPACE,
    );
    const schema = descriptor?.parameters as
      | {
          properties?: {
            expectedMutation?: {
              anyOf?: (CommandSchema & { oneOf?: CommandSchema[] })[];
            };
          };
        }
      | undefined;
    const alternatives = schema?.properties?.expectedMutation?.anyOf;
    if (!descriptor || !Array.isArray(alternatives))
      return new Response(null, { status: 400 });
    const commands = alternatives.flatMap((entry) => entry.oneOf ?? [entry]);
    const { threadId, runId } = input;
    const events: Event[] = [{ type: EventType.RUN_STARTED, threadId, runId }];
    const finish = (pendingToolCallIds?: string[]) =>
      events.push({
        type: EventType.RUN_FINISHED,
        threadId,
        runId,
        ...(pendingToolCallIds && {
          outcome: { type: 'success', pendingToolCallIds },
        }),
      });
    const reply = (content: string) => {
      const messageId = `${runId}:reply`;
      events.push(
        { type: EventType.TEXT_MESSAGE_START, messageId, role: 'assistant' },
        { type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta: content },
        { type: EventType.TEXT_MESSAGE_END, messageId },
      );
      events.push({
        type: EventType.RUN_FINISHED,
        threadId,
        runId,
        result:
          scenario === 'dependent'
            ? { status: 'incomplete', message: 'Opaque host metadata' }
            : { hostTrace: `${runId}:trace` },
      });
    };
    const call = (
      toolCallId: string,
      intent: string,
      expectedMutation: ({ kind: string } & Record<string, unknown>) | null,
      close = true,
    ) => {
      const command = commands.find((schema) =>
        expectedMutation === null
          ? schema.type === 'null'
          : schema.properties?.kind?.const === expectedMutation.kind,
      );
      if (
        !command ||
        (expectedMutation &&
          !command.required?.every((field) =>
            Object.hasOwn(expectedMutation, field),
          ))
      )
        throw new Error(
          'The registered descriptor does not advertise this command.',
        );
      const args = JSON.stringify({ intent, expectedMutation });
      const messageId = `${runId}:original`;
      pending = { args, messageId, runId, threadId, toolCallId };
      const midpoint = Math.floor(args.length / 2);
      events.push(
        {
          type: EventType.TOOL_CALL_START,
          toolCallName: descriptor.name,
          toolCallId,
          ...(scenario !== 'dependent' && { parentMessageId: messageId }),
          ...(scenario === 'subagent' && { subagentRunId: 'subagent' }),
        },
        {
          type: EventType.TOOL_CALL_ARGS,
          toolCallId,
          delta: args.slice(0, midpoint),
        },
        {
          type: EventType.TOOL_CALL_ARGS,
          toolCallId,
          delta: args.slice(midpoint),
        },
      );
      if (close) events.push({ type: EventType.TOOL_CALL_END, toolCallId });
      if (scenario === 'dependent') {
        events.push({
          type: EventType.MESSAGES_SNAPSHOT,
          messages: [
            ...input.messages,
            {
              id: messageId,
              role: 'assistant',
              toolCalls: [
                {
                  id: toolCallId,
                  type: 'function',
                  function: { name: descriptor.name, arguments: args },
                },
              ],
            },
          ],
        });
      }
    };
    const issued = pending;
    if (issued) {
      const last = input.messages.at(-1);
      const parent = input.messages.at(-2);
      if (
        threadId !== issued.threadId ||
        input.parentRunId !== issued.runId ||
        last?.role !== 'tool' ||
        last.toolCallId !== issued.toolCallId ||
        typeof last.content !== 'string' ||
        parent?.id !== issued.messageId ||
        parent.role !== 'assistant' ||
        parent.toolCalls?.length !== 1 ||
        parent.toolCalls[0].id !== issued.toolCallId ||
        parent.toolCalls[0].function.name !== descriptor.name ||
        parent.toolCalls[0].function.arguments !== issued.args
      )
        return new Response(null, { status: 409 });
      const result = FrontendResultSchema.parse(JSON.parse(last.content));
      if (
        result.threadId !== issued.threadId ||
        result.runId !== issued.runId ||
        result.toolCallId !== issued.toolCallId
      )
        return new Response(null, { status: 409 });
      pending = undefined;
      switch (scenario) {
        case 'dependent':
          if (
            result.status !== 'applied' ||
            result.effect !== 'write' ||
            typeof result.evidence.recordId !== 'string' ||
            result.evidence.version !== (issued.toolCallId === 'create' ? 1 : 2)
          )
            return new Response(null, { status: 409 });
          if (issued.toolCallId === 'create') {
            recordId = result.evidence.recordId;
            call(
              'append',
              `Append ${journalWorkload.text} to ${recordId} at version ${result.evidence.version}`,
              {
                kind: 'journal.append',
                target: { id: recordId, version: result.evidence.version },
                text: journalWorkload.text,
              },
            );
            finish([]);
          } else if (result.evidence.recordId === recordId)
            reply(journalWorkload.dependentReply);
          else return new Response(null, { status: 409 });
          break;
        case 'view':
          if (
            result.status !== 'applied' ||
            result.effect !== 'view' ||
            !result.screen.some(({ vesselId }) => vesselId === 'journal')
          )
            return new Response(null, { status: 409 });
          reply(journalWorkload.viewReply);
          break;
        case 'unknown':
        case 'retry-unknown':
        case 'refused':
          if (result.status !== (scenario === 'refused' ? 'failed' : 'unknown'))
            return new Response(null, { status: 409 });
          if (scenario === 'retry-unknown') {
            call('repeat', 'Repeat Create Journal 旅', {
              kind: 'journal.create',
              title: '旅',
              date: '2026-11-09',
            });
            finish();
          } else
            reply(
              result.status === 'unknown'
                ? journalWorkload.unknownReply
                : 'The write was refused.',
            );
          break;
        default:
          return new Response(null, { status: 409 });
      }
    } else {
      call(
        'create',
        scenario === 'view'
          ? journalWorkload.view
          : journalWorkload.createIntent,
        scenario === 'view' ? null : journalWorkload.create,
        scenario !== 'incomplete',
      );
      if (scenario === 'duplicate')
        call('create', 'Show another Journal', null);
      if (scenario === 'concurrent') call('view', 'Show another Journal', null);
      finish(
        scenario === 'bad-pending'
          ? ['different']
          : scenario === 'dependent'
            ? ['create']
            : undefined,
      );
    }
    received.push(input);
    const encoder = new TextEncoder();
    const frame = (event: Event) =>
      encoder.encode(
        `: fixture\r\ndata: ${JSON.stringify(EventSchemas.parse(event))}\r\n\r\n`,
      );
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          if (scenario === 'oversized') {
            controller.enqueue(encoder.encode(`: ${'x'.repeat(2_000_000)}\n`));
            controller.close();
            return;
          }
          for (const event of events) {
            if (scenario === 'late' && event.type === 'RUN_FINISHED') {
              waiting.resolve();
              await release.promise;
            }
            const bytes = frame(event);
            const multibyte = bytes.findIndex((byte) => byte >= 0xe0);
            const split =
              multibyte === -1 ? Math.floor(bytes.length / 2) : multibyte + 1;
            controller.enqueue(bytes.subarray(0, split));
            controller.enqueue(bytes.subarray(split));
            if (event.type === EventType.TOOL_CALL_START)
              emitted.push({ runId, callId: event.toolCallId });
            if (event.type === EventType.RUN_FINISHED) emitted.push({ runId });
          }
          controller.close();
        } catch (error) {
          controller.error(error);
        }
      },
    });
    return new Response(body, {
      headers: { 'content-type': 'text/event-stream' },
    });
  };
  return {
    post,
    received,
    arrivals,
    emitted,
    headerNames,
    waiting: waiting.promise,
    release: release.resolve,
  };
}
