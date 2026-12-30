import { describe, expect, test } from 'bun:test';

import type { KeepLayoutExpectation } from './keep-layout-case.js';
import { type KeepLayoutOutcome, scoreKeepLayout } from './score.js';

const findSimilar: KeepLayoutExpectation = {
  outcome: 'light',
  sequences: [
    [
      {
        instanceId: 'catalog-main',
        action: 'findSimilarProducts',
        params: { sku: 'DOG-DRY-SUMMIT-ADULT-30', lowerFatOnly: true },
      },
    ],
  ],
};

const light = (
  ...picks: {
    instanceId: string;
    action: string;
    params?: Record<string, unknown>;
  }[]
): KeepLayoutOutcome => ({
  kind: 'light',
  picks: picks.map((pick) => ({ params: {}, ...pick })),
});

describe('scoreKeepLayout', () => {
  test('a light answer with the expected Action and parameters is correct', () => {
    expect(
      scoreKeepLayout(
        findSimilar,
        light({
          instanceId: 'catalog-main',
          action: 'findSimilarProducts',
          params: { sku: 'DOG-DRY-SUMMIT-ADULT-30', lowerFatOnly: true },
        }),
      ),
    ).toEqual({ verdict: 'correct_light' });
  });

  test('a light answer with the right Action but a wrong parameter is wrong', () => {
    expect(
      scoreKeepLayout(
        findSimilar,
        light({
          instanceId: 'catalog-main',
          action: 'findSimilarProducts',
          params: { sku: 'DOG-DRY-SUMMIT-HW-30', lowerFatOnly: true },
        }),
      ),
    ).toEqual({ verdict: 'wrong_light', wrong: 'wrong_parameters' });
  });

  test('a missing or unexpected parameter is a wrong parameter', () => {
    expect(
      scoreKeepLayout(
        findSimilar,
        light({
          instanceId: 'catalog-main',
          action: 'findSimilarProducts',
          params: { sku: 'DOG-DRY-SUMMIT-ADULT-30' },
        }),
      ),
    ).toEqual({ verdict: 'wrong_light', wrong: 'wrong_parameters' });
    expect(
      scoreKeepLayout(
        findSimilar,
        light({
          instanceId: 'catalog-main',
          action: 'findSimilarProducts',
          params: {
            sku: 'DOG-DRY-SUMMIT-ADULT-30',
            lowerFatOnly: true,
            maxFatPercent: 10,
          },
        }),
      ),
    ).toEqual({ verdict: 'wrong_light', wrong: 'wrong_parameters' });
  });

  test('an allowed extra parameter with an allowed value stays correct', () => {
    const expectation: KeepLayoutExpectation = {
      outcome: 'light',
      sequences: [
        [
          {
            instanceId: 'cart-main',
            action: 'addToCart',
            params: { sku: 'DOG-DRY-SUMMIT-HW-30' },
            allowExtra: { quantity: [1] },
          },
        ],
      ],
    };
    const pick = (quantity: number) =>
      light({
        instanceId: 'cart-main',
        action: 'addToCart',
        params: { sku: 'DOG-DRY-SUMMIT-HW-30', quantity },
      });
    expect(scoreKeepLayout(expectation, pick(1)).verdict).toBe('correct_light');
    expect(scoreKeepLayout(expectation, pick(2))).toEqual({
      verdict: 'wrong_light',
      wrong: 'wrong_parameters',
    });
  });

  test('names a wrong Action and a wrong Instance apart', () => {
    expect(
      scoreKeepLayout(
        findSimilar,
        light({ instanceId: 'catalog-main', action: 'clearSearch' }),
      ),
    ).toEqual({ verdict: 'wrong_light', wrong: 'wrong_action' });
    expect(
      scoreKeepLayout(
        findSimilar,
        light({
          instanceId: 'orders-main',
          action: 'findSimilarProducts',
          params: { sku: 'DOG-DRY-SUMMIT-ADULT-30', lowerFatOnly: true },
        }),
      ),
    ).toEqual({ verdict: 'wrong_light', wrong: 'wrong_instance' });
  });

  test('a sequence of a different length is a wrong step count', () => {
    expect(
      scoreKeepLayout(
        findSimilar,
        light(
          {
            instanceId: 'catalog-main',
            action: 'findSimilarProducts',
            params: { sku: 'DOG-DRY-SUMMIT-ADULT-30', lowerFatOnly: true },
          },
          { instanceId: 'catalog-main', action: 'clearSearch' },
        ),
      ),
    ).toEqual({ verdict: 'wrong_light', wrong: 'wrong_step_count' });
  });

  test('any listed sequence counts as correct', () => {
    const expectation: KeepLayoutExpectation = {
      outcome: 'light',
      sequences: [
        [{ instanceId: 'orders-main', action: 'showMostRecentOrder' }],
        [
          {
            instanceId: 'orders-main',
            action: 'showOrderDetails',
            params: { orderId: 'ORD-10455' },
          },
        ],
      ],
    };
    expect(
      scoreKeepLayout(
        expectation,
        light({
          instanceId: 'orders-main',
          action: 'showOrderDetails',
          params: { orderId: 'ORD-10455' },
        }),
      ).verdict,
    ).toBe('correct_light');
  });

  test('a hand-off where a light answer was expected is a missed light answer', () => {
    expect(
      scoreKeepLayout(findSimilar, {
        kind: 'handoff',
        code: 'ambiguous_target',
      }),
    ).toEqual({ verdict: 'missed_light' });
  });

  test('a hand-off with the expected code is a correct hand-off', () => {
    expect(
      scoreKeepLayout(
        { outcome: 'handoff', codes: ['screen_must_change'] },
        { kind: 'handoff', code: 'screen_must_change' },
      ),
    ).toEqual({ verdict: 'correct_handoff' });
    expect(
      scoreKeepLayout(
        { outcome: 'handoff', codes: 'any' },
        { kind: 'handoff', code: 'decision_timeout' },
      ),
    ).toEqual({ verdict: 'correct_handoff' });
  });

  test('a hand-off with a different code is reported as mismatched', () => {
    expect(
      scoreKeepLayout(
        { outcome: 'handoff', codes: ['screen_must_change'] },
        { kind: 'handoff', code: 'target_not_visible' },
      ),
    ).toEqual({ verdict: 'mismatched_handoff' });
  });

  test('a light answer where a hand-off was expected is wrong', () => {
    expect(
      scoreKeepLayout(
        { outcome: 'handoff', codes: ['layout_no_longer_fits'] },
        light({ instanceId: 'catalog-main', action: 'clearSearch' }),
      ),
    ).toEqual({ verdict: 'wrong_light', wrong: 'should_hand_off' });
  });

  test('a run error is its own verdict', () => {
    expect(
      scoreKeepLayout(findSimilar, { kind: 'error', message: 'boom' }),
    ).toEqual({ verdict: 'error' });
  });
});
