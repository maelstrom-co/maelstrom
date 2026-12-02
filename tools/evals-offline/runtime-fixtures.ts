import type { PlannerCandidate } from '@maelstrom-co/engine';
import { getScenario } from '@maelstrom-co/evals/adapters/offline-case';
import { plannerAdapter } from '@maelstrom-co/evals/adapters/planner';
import { stageAdapter } from '@maelstrom-co/evals/adapters/stage';
import { fakePluginWith } from '@maelstrom-co/evals/core/__test-helpers__/fake-planner';
import { resolveArms } from '@maelstrom-co/evals/core/arms';
import type { ReplaySource } from '@maelstrom-co/evals/core/replay';
import type { EvalOptions } from '@maelstrom-co/evals/core/run';
import { registerStageEval } from '@maelstrom-co/evals/core/stage-eval';
import { typesafeClientBuilder } from '@maelstrom-co/evals/plugins/jev/client-builder';
import { actionsModuleWith } from '@maelstrom-co/evals/plugins/jev/stages/actions';
import { typesafeSettings } from '@maelstrom-co/evals/plugins/jev/typesafe-settings';
import {
  conversation,
  scriptedFetch,
  TEST_MODEL,
} from '@maelstrom-co/planner-jev/_testing';
import { ok } from '@maelstrom-co/protocol';

type AnyTextAdapter = EvalOptions['adapter'];

export const preserve = getScenario('preserve');
const candidate = {
  type: 'plan',
  userMessage: 'Unchanged',
  rationale: 'Keep synthetic layout',
  executionPlan: [],
  layout: {
    tree:
      preserve.request.layout.type === 'tiling'
        ? preserve.request.layout.tree
        : [],
    instances: preserve.request.instances,
  },
} as PlannerCandidate;
const unusedAdapter = {
  kind: 'text',
  name: 'unused',
  model: 'unused',
  chatStream: () => {
    throw new Error('No LLM allowed');
  },
} as unknown as AnyTextAdapter;
export function planner(
  replay?: ReplaySource,
  calls = { count: 0 },
  defer = false,
  selected = defer ? getScenario('generate-content') : preserve,
  messages = { userMessage: 'Unchanged', rationale: 'Keep synthetic layout' },
  judging: Pick<EvalOptions, 'judge' | 'judgeRubric'> = {},
) {
  const answer: PlannerCandidate = {
    ...candidate,
    ...messages,
    layout: {
      tree:
        selected.request.layout.type === 'tiling'
          ? selected.request.layout.tree
          : [],
      instances: selected.request.instances,
    },
  };
  const plugin = fakePluginWith({
    candidate: () => {
      calls.count++;
      return answer;
    },
    ...(defer && { deferAt: 'pick' as const }),
  });
  const arm = resolveArms([plugin], ['fake'])[0];
  return plannerAdapter({
    scenario: selected,
    arm,
    provenance: replay
      ? 'synthetic-upstream-replay/downstream-mock'
      : 'real-engine/mocked-planner',
    runtime: {
      ...judging,
      adapter: unusedAdapter,
      fallback: () => async () => ok(answer),
      ...(replay && { replay: { source: replay, through: 'select' } }),
    },
  });
}

export function stage(
  id: string,
  pending = true,
  destination = 'Studio Vortex HQ',
  pick = 'map-main/showRoute',
  judging: Pick<EvalOptions, 'judge' | 'judgeRubric'> = {},
) {
  const transport = scriptedFetch(
    conversation({
      actions: [
        {
          pick,
          params: {
            destination: pending ? 'stated_elsewhere' : { value: destination },
          },
        },
      ],
    }),
  );
  const module = actionsModuleWith({
    client: typesafeClientBuilder(
      typesafeSettings({
        apiKey: 'synthetic-test-key',
        model: TEST_MODEL,
        fetch: transport.fetch,
      }),
    ),
  });
  return {
    adapter: stageAdapter({
      ...judging,
      module: registerStageEval(module),
      scenario: getScenario(id),
      variant: 'stepwise',
      provenance: 'gold-input/real-stage/scripted-transport',
    }),
    calls: transport.calls,
  };
}
