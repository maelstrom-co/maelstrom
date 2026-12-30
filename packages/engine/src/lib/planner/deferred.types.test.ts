import { expect, test } from 'bun:test';

import type { Deferred, StageError } from './stage.js';
import { deferred } from './stage.js';

type LightCode = 'target_not_visible' | 'parameter_missing';

test('a planner narrows deferral codes with its own union', () => {
  const narrowed: Deferred<LightCode> = deferred<LightCode>({
    source: 'light',
    code: 'target_not_visible',
  });
  const widened: StageError = narrowed;

  // @ts-expect-error a code outside the union is rejected
  deferred<LightCode>({ code: 'screen_must_change' });

  const literal: Deferred<LightCode> = {
    _tag: 'Deferred',
    reason: 'light/parameter_missing',
    // @ts-expect-error a literal outside the union is rejected
    code: 'screen_must_change',
  };

  expect(widened).toBe(narrowed);
  expect(literal.reason).toBe('light/parameter_missing');
});
