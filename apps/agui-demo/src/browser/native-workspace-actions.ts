import type {
  CommandProcessor,
  Command,
  ExecuteActionsCommand,
} from '@maelstrom-co/client';

export function nativeWorkspaceActions(processor: CommandProcessor) {
  let active: ExecuteActionsCommand | undefined;
  const claimed = new Set<number>();
  const start = processor.events.on('command_start', ({ command }) => {
    if (command.kind !== 'execute_actions') return;
    active = command;
    claimed.clear();
  });
  const clear = ({ command }: { command: Command }) => {
    if (active !== command) return;
    active = undefined;
    claimed.clear();
  };
  const complete = processor.events.on('command_complete', clear);
  const error = processor.events.on('processing_error', clear);
  return {
    claimAction(instanceId: string, action: string) {
      if (!active?.requestId) throw new Error('No active application plan.');
      const index = active.executionPlan.findIndex(
        (step, index) =>
          !claimed.has(index) &&
          step.instanceId === instanceId &&
          step.action === action,
      );
      if (index < 0 || index > 255)
        throw new Error('Action was not issued or was already claimed.');
      claimed.add(index);
      return { requestId: active.requestId, index };
    },
    dispose() {
      start();
      complete();
      error();
      active = undefined;
      claimed.clear();
    },
  };
}
