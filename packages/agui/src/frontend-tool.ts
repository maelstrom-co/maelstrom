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

const maxCalls = 200;

/** A callable executor bound to the lifetime of one thread and binding. */
export type FrontendToolHandler = ((
  call: CompletedFrontendCall,
) => Promise<ToolMessage>) & {
  /** Distinct calls this binding can still admit. An admitted failure counts. */
  readonly remainingCapacity: number;
};

/** The idle handler cannot admit another distinct call on this binding. */
export class FrontendToolCapacityError extends Error {
  /** Reports exhaustion without a tool result or an execution attempt. */
  constructor() {
    super('Frontend tool capacity is exhausted on this binding.');
    this.name = 'FrontendToolCapacityError';
  }
}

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
): FrontendToolHandler {
  const used = new Set<string>();
  let running = false;
  const handle = async (call: CompletedFrontendCall): Promise<ToolMessage> => {
    lifetime.throwIfAborted();
    const owned = parseFrontendCall(call.scope, call.call);
    const issuingScope = { ...owned.scope };
    if (
      running ||
      issuingScope.threadId !== threadId ||
      used.has(issuingScope.toolCallId)
    )
      throw new Error('Frontend call is not available on this binding.');
    if (used.size >= maxCalls) throw new FrontendToolCapacityError();
    used.add(issuingScope.toolCallId);
    running = true;
    try {
      const executed = await execute(owned, lifetime);
      lifetime.throwIfAborted();
      const result = FrontendResultSchema.parse({
        ...executed,
        ...issuingScope,
      });
      return {
        id: crypto.randomUUID(),
        role: 'tool',
        toolCallId: issuingScope.toolCallId,
        content: JSON.stringify(result),
        ...(result.status === 'applied' ? {} : { error: result.status }),
      };
    } finally {
      running = false;
    }
  };
  return Object.defineProperty(handle, 'remainingCapacity', {
    get: () => maxCalls - used.size,
  }) as FrontendToolHandler;
}
