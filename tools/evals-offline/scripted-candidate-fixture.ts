import { plannerAdapter } from '@maelstrom-co/evals/adapters/planner';
import {
  type ScriptedCandidateData,
  scriptedCandidateDataSchema,
} from '@maelstrom-co/evals/adapters/scripted-candidate';
import { fakePluginWith } from '@maelstrom-co/evals/core/__test-helpers__/fake-planner';
import { resolveArms } from '@maelstrom-co/evals/core/arms';
import type { EvalOptions } from '@maelstrom-co/evals/core/run';
import { variantScenarioFromCase } from '@maelstrom-co/evals/core/variant-case';

/**
 * Real Engine scoring of a JSON-backed scenario with independent candidate
 * evidence and no model. The case JSON stores the candidate without a `type`
 * tag, so the planner adds `type: 'plan'`.
 */
export function scriptedCandidate(
  fixture: ScriptedCandidateData,
  definition: unknown,
  judging: Pick<EvalOptions, 'judge' | 'judgeRubric'> = {},
) {
  const { candidate } = scriptedCandidateDataSchema.parse(fixture);
  const plugin = fakePluginWith({
    candidate: () => ({ type: 'plan', ...structuredClone(candidate) }),
  });
  const adapter = plannerAdapter({
    scenario: variantScenarioFromCase(definition),
    arm: resolveArms([plugin], ['fake-baseline'])[0],
    provenance: 'real-engine/scripted-candidate/no-model; json-backed variant',
    runtime: {
      ...judging,
      adapter: {
        kind: 'text',
        name: 'forbidden',
        model: 'no-model',
        chatStream() {
          throw new Error(
            'Model calls are forbidden in scripted-candidate cases',
          );
        },
      } as unknown as EvalOptions['adapter'],
      fallback: () => async () => {
        throw new Error(
          'Fallback calls are forbidden in scripted-candidate cases',
        );
      },
    },
  });
  return {
    ...adapter,
    async execute(context: Parameters<typeof adapter.execute>[0]) {
      context.record({
        kind: 'diagnostic',
        producer: 'scripted-candidate',
        value: { candidate },
      });
      return adapter.execute(context);
    },
  };
}
