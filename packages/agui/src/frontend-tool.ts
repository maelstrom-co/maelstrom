import type { ToolMessage } from '@ag-ui/core';
import {
  type CompletedFrontendCall,
  type FrontendResult,
  FrontendResultSchema,
  parseFrontendCall,
} from '@maelstrom-co/agui-protocol';

/** Result of the application executor, before the handler attaches issuing IDs. */
export type FrontendExecutionResult = FrontendResult extends infer Result
  ? Result extends FrontendResult
    ? Omit<Result, keyof CompletedFrontendCall['scope']>
    : never
  : never;

/**
 * Claims a completed call before awaiting its single application execution.
 * Keep one handler per binding/thread. An executor must settle only its own
 * request and must never replay a write on cancellation or uncertainty.
 */
export function createFrontendToolHandler(
  threadId: string,
  lifetime: AbortSignal,
  execute: (
    call: CompletedFrontendCall,
    signal: AbortSignal,
  ) => Promise<FrontendExecutionResult>,
): (call: CompletedFrontendCall) => Promise<ToolMessage> {
  const used = new Set<string>();
  let running = false;
  return async (call) => {
    lifetime.throwIfAborted();
    const owned = parseFrontendCall(call.scope, call.call);
    if (
      running ||
      owned.scope.threadId !== threadId ||
      used.has(owned.scope.toolCallId) ||
      used.size >= 200
    )
      throw new Error('Frontend call is not available on this binding.');
    used.add(owned.scope.toolCallId);
    running = true;
    try {
      const executed = await execute(owned, lifetime);
      lifetime.throwIfAborted();
      const result = FrontendResultSchema.parse({
        ...executed,
        ...owned.scope,
      });
      return {
        id: crypto.randomUUID(),
        role: 'tool',
        toolCallId: owned.scope.toolCallId,
        content: JSON.stringify(result),
        ...(result.status === 'applied' ? {} : { error: result.status }),
      };
    } finally {
      running = false;
    }
  };
}
