import { beforeAll, describe, expect, test } from 'bun:test';

import type { VesselDefinition } from '@maelstrom-co/protocol';
import { ok } from '@maelstrom-co/protocol';

import { LIGHT_TIER_INTENTS } from './fixtures/light-tier-intents.js';
import { loadShopVessels } from './fixtures/shop-vessels.js';
import { idealAsk } from './ideal-ask.js';
import type { KeepLayoutCase } from './keep-layout-case.js';
import { formatKeepLayoutReport, summarizeKeepLayout } from './report.js';
import { runKeepLayoutEval } from './run.js';

let vessels: readonly VesselDefinition[];

beforeAll(async () => {
  vessels = await loadShopVessels();
});

const byId = (id: string): KeepLayoutCase => {
  const entry = LIGHT_TIER_INTENTS.find((candidate) => candidate.id === id);
  if (!entry) throw new Error(`no intent ${id}`);
  return entry;
};

describe('runKeepLayoutEval with the scripted Ask', () => {
  test('accounts for every intent and scores each as expected', async () => {
    const rows = await runKeepLayoutEval({
      cases: LIGHT_TIER_INTENTS,
      vessels,
      askFor: idealAsk,
    });

    expect(rows.map((row) => row.testCase.id)).toEqual(
      LIGHT_TIER_INTENTS.map((entry) => entry.id),
    );
    expect(
      rows
        .filter(
          (row) =>
            row.score.verdict !== 'correct_light' &&
            row.score.verdict !== 'correct_handoff',
        )
        .map((row) => [row.testCase.id, row.outcome]),
    ).toEqual([]);

    const summary = summarizeKeepLayout(rows);
    expect(summary.total).toBe(30);
    expect(summary.answered).toBe(summary.expectedLight);
    expect(summary.byEffect.side_effect.total).toBeGreaterThan(0);
    expect(
      summary.byEffect.view.total + summary.byEffect.side_effect.total,
    ).toBe(30);
    expect(summary.decisionLatency.count).toBe(30);

    const report = formatKeepLayoutReport(rows, 'scripted');
    for (const entry of LIGHT_TIER_INTENTS)
      expect(report).toContain(`${entry.id}: "${entry.intent}"`);
    expect(report).toContain('Prototype reference: 13 of 13');
  });

  test('ships a two-step sequence with one continuation call', async () => {
    const [row] = await runKeepLayoutEval({
      cases: [byId('last-order-then-lower-fat')],
      vessels,
      askFor: idealAsk,
    });
    expect(row?.decisions).toBe(2);
    expect(row?.outcome).toEqual({
      kind: 'light',
      picks: [
        {
          instanceId: 'orders-main',
          action: 'showMostRecentOrder',
          params: {},
        },
        {
          instanceId: 'catalog-main',
          action: 'findSimilarProducts',
          params: { sku: 'DOG-DRY-SUMMIT-ADULT-30', lowerFatOnly: true },
        },
      ],
    });
  });

  test('reads a hand-off from the structured deferral code and detail', async () => {
    const [row] = await runKeepLayoutEval({
      cases: [byId('lower-fat-in-narrow-tile')],
      vessels,
      askFor: idealAsk,
    });
    expect(row?.outcome).toEqual({
      kind: 'handoff',
      code: 'layout_no_longer_fits',
      detail: { instanceId: 'catalog-main', variant: 'results' },
    });
  });

  test('counts a wrong answer and a mismatched hand-off from a misbehaving client', async () => {
    const rows = await runKeepLayoutEval({
      cases: [byId('dry-cat-food'), byId('hide-checkout')],
      vessels,
      askFor: () => async () =>
        ok({
          answers: {
            screen: { choice: 'no', confidence: 1, probability: 0 },
            action: { choice: 'not_on_screen', confidence: 1 },
            more_steps: { choice: 'no', confidence: 1, probability: 0 },
          },
          usage: { inputTokens: 0, outputTokens: 0 },
        }),
    });
    expect(rows.map((row) => row.score)).toEqual([
      { verdict: 'missed_light' },
      { verdict: 'mismatched_handoff' },
    ]);
    const summary = summarizeKeepLayout(rows);
    expect(summary.handoffCodes).toEqual([
      { code: 'target_not_visible', observed: 2, expected: 0 },
    ]);
  });

  test('a decision call that outlasts the timeout hands off as decision_timeout', async () => {
    const [row] = await runKeepLayoutEval({
      cases: [byId('dry-cat-food')],
      vessels,
      timeoutMs: 5,
      askFor: () => (_stage, _evaluation, ctx) =>
        new Promise((_resolve, reject) => {
          ctx.signal?.addEventListener('abort', () =>
            reject(new Error('aborted')),
          );
        }),
    });
    expect(row?.outcome.kind).toBe('handoff');
    expect(row?.outcome.kind === 'handoff' && row.outcome.code).toBe(
      'decision_timeout',
    );
    expect(row?.decisions).toBe(1);
    expect(row?.decisionMs).toBeLessThanOrEqual(5);
  });

  test('a fixture naming an Action the tier does not offer is an error row naming the case', async () => {
    const broken: KeepLayoutCase = {
      ...byId('dry-cat-food'),
      ideal: {
        kind: 'steps',
        steps: [{ instanceId: 'catalog-main', action: 'noSuchAction' }],
      },
    };
    const [row] = await runKeepLayoutEval({
      cases: [broken],
      vessels,
      askFor: idealAsk,
    });
    expect(row?.outcome).toEqual({
      kind: 'error',
      message:
        'dry-cat-food: catalog-main.noSuchAction is not an action option',
    });
    expect(row?.score).toEqual({ verdict: 'error' });
  });

  test('a misspelled parameter answer is an error row naming the case and parameter', async () => {
    const broken: KeepLayoutCase = {
      ...byId('dry-cat-food'),
      ideal: {
        kind: 'steps',
        steps: [
          {
            instanceId: 'catalog-main',
            action: 'searchProducts',
            params: { species: { answer: 'stated_elswhere' } },
          },
        ],
      },
    };
    const [row] = await runKeepLayoutEval({
      cases: [broken],
      vessels,
      askFor: idealAsk,
    });
    expect(row?.outcome).toEqual({
      kind: 'error',
      message:
        'dry-cat-food: parameter species has unknown answer "stated_elswhere"',
    });
  });

  test('a decision_error deferral is an error, never a hand-off any code accepts', async () => {
    const [row] = await runKeepLayoutEval({
      cases: [byId('open-hidden-checkout')],
      vessels,
      askFor: () => async () =>
        ok({
          answers: {
            screen: { choice: 'no', confidence: 1, probability: 0 },
          },
          usage: { inputTokens: 0, outputTokens: 0 },
        }),
    });
    expect(row?.outcome.kind).toBe('error');
    expect(row?.outcome.kind === 'error' && row.outcome.message).toStartWith(
      'decision_error: ',
    );
    expect(row?.score).toEqual({ verdict: 'error' });
  });
});
