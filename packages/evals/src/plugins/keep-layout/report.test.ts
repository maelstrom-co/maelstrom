import { describe, expect, test } from 'bun:test';

import type { KeepLayoutCase } from './keep-layout-case.js';
import {
  formatKeepLayoutReport,
  PROTOTYPE_REFERENCE,
  summarizeKeepLayout,
} from './report.js';
import type { KeepLayoutRow } from './run.js';

const viewCase: KeepLayoutCase = {
  id: 'clear-search',
  chart: 'full',
  intent: 'Clear the search',
  effect: 'view',
  expect: {
    outcome: 'light',
    sequences: [[{ instanceId: 'catalog-main', action: 'clearSearch' }]],
  },
};

const sideEffectCase: KeepLayoutCase = {
  id: 'empty-cart',
  chart: 'full',
  intent: 'Empty my cart',
  effect: 'side_effect',
  expect: {
    outcome: 'light',
    sequences: [[{ instanceId: 'cart-main', action: 'clearCart' }]],
  },
};

const handoffCase: KeepLayoutCase = {
  id: 'hide-checkout',
  chart: 'full',
  intent: 'Hide the checkout',
  effect: 'view',
  expect: { outcome: 'handoff', codes: ['screen_must_change'] },
  ideal: { kind: 'screen_change' },
};

const rows: readonly KeepLayoutRow[] = [
  {
    testCase: viewCase,
    outcome: {
      kind: 'light',
      picks: [
        { instanceId: 'catalog-main', action: 'clearSearch', params: {} },
      ],
    },
    score: { verdict: 'correct_light' },
    turnMs: 260,
    decisionMs: 250,
    decisions: 1,
  },
  {
    testCase: sideEffectCase,
    outcome: {
      kind: 'light',
      picks: [
        { instanceId: 'cart-main', action: 'removeFromCart', params: {} },
      ],
    },
    score: { verdict: 'wrong_light', wrong: 'wrong_action' },
    turnMs: 320,
    decisionMs: 300,
    decisions: 1,
  },
  {
    testCase: handoffCase,
    outcome: { kind: 'handoff', code: 'target_not_visible' },
    score: { verdict: 'mismatched_handoff' },
    turnMs: 200,
    decisionMs: 200,
    decisions: 1,
  },
];

describe('summarizeKeepLayout', () => {
  test('counts verdicts, wrong reasons and hand-off codes', () => {
    const summary = summarizeKeepLayout(rows);
    expect(summary.total).toBe(3);
    expect(summary.verdicts.correct_light).toBe(1);
    expect(summary.wrong.wrong_action).toBe(1);
    expect(summary.answered).toBe(2);
    expect(summary.expectedLight).toBe(2);
    expect(summary.handoffs).toBe(1);
    expect(summary.handoffCodes).toEqual([
      { code: 'target_not_visible', observed: 1, expected: 0 },
    ]);
  });

  test('splits side-effect intents from view intents', () => {
    const { byEffect } = summarizeKeepLayout(rows);
    expect(byEffect.side_effect.total).toBe(1);
    expect(byEffect.side_effect.verdicts.wrong_light).toBe(1);
    expect(byEffect.view.total).toBe(2);
    expect(byEffect.view.verdicts.correct_light).toBe(1);
  });

  test('takes p50 and max decision latency over every intent and light-tier latency over answered intents', () => {
    const summary = summarizeKeepLayout(rows);
    expect(summary.decisionLatency).toEqual({ p50: 250, max: 300, count: 3 });
    expect(summary.lightTierLatency).toEqual({
      p50: 260,
      max: 320,
      count: 2,
    });
    expect(summarizeKeepLayout([]).decisionLatency).toEqual({ count: 0 });
  });
});

describe('formatKeepLayoutReport', () => {
  test('prints each intent, the summary and the prototype reference', () => {
    const report = formatKeepLayoutReport(rows, 'scripted');
    expect(report).toContain('Light-tier eval: 3 intents, scripted.');
    expect(report).toContain('wrong_light (wrong_action)');
    expect(report).toContain('HANDOFF target_not_visible');
    expect(report).toContain('mismatched hand-offs  1');
    expect(report).toContain('side-effect intents   1 intents: wrong_light=1');
    expect(report).toContain('decision latency      p50 250ms, max 300ms');
    expect(report).toContain(
      `Prototype reference: ${PROTOTYPE_REFERENCE.lightCorrect} of 13 light answers correct, 17 of 30 hand-offs, about 248 ms p50.`,
    );
    expect(report).toContain('different expectations');
  });
});
