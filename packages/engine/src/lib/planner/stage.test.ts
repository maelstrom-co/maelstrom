import { describe, expect, test } from 'bun:test';

import { makeStageContext } from '../__test-helpers__/stage-context.js';
import { providerError } from '../errors.js';
import {
  deferred,
  enumSnapshotFor,
  isDeferred,
  unhandledDeferralError,
} from './stage.js';

describe('Deferred', () => {
  test('deferred builds a tagged value and isDeferred recognises only it', () => {
    const value = deferred('scope unsupported');

    expect(value).toEqual({ _tag: 'Deferred', reason: 'scope unsupported' });
    expect(isDeferred(value)).toBe(true);
    expect(isDeferred(providerError('upstream', new Error('x')))).toBe(false);
  });

  test('a structured deferral derives its reason from source and code and keeps detail', () => {
    const value = deferred({
      source: 'select',
      code: 'target_not_visible',
      detail: { instanceId: 'cart-1' },
    });

    expect(value).toStrictEqual({
      _tag: 'Deferred',
      reason: 'select/target_not_visible',
      source: 'select',
      code: 'target_not_visible',
      detail: { instanceId: 'cart-1' },
    });
    expect(isDeferred(value)).toBe(true);
  });

  test('a structured deferral without a source uses the code as its reason', () => {
    expect(deferred({ code: 'parameter_missing' })).toStrictEqual({
      _tag: 'Deferred',
      reason: 'parameter_missing',
      code: 'parameter_missing',
    });
  });

  test('an explicit reason on a structured deferral is kept verbatim', () => {
    expect(
      deferred({ source: 'light', code: 'decision_timeout', reason: 'slow' }),
    ).toStrictEqual({
      _tag: 'Deferred',
      reason: 'slow',
      source: 'light',
      code: 'decision_timeout',
    });
  });

  test('a text deferral carries no structured fields', () => {
    expect(deferred('scope unsupported')).toStrictEqual({
      _tag: 'Deferred',
      reason: 'scope unsupported',
    });
  });

  test('an unhandled deferral maps to ValidationError on field "planner"', () => {
    expect(unhandledDeferralError(deferred('no match'))).toMatchObject({
      _tag: 'ValidationError',
      field: 'planner',
      message: 'planner deferred: no match',
    });
  });
});

describe('enumSnapshotFor', () => {
  test('returns the context snapshot for the exact catalog it was built from', () => {
    const ctx = makeStageContext();

    const snapshot = enumSnapshotFor(ctx, ctx.origin.request.vessels);

    expect(snapshot).toBeDefined();
    expect(snapshot).toBe(ctx.enumSnapshot);
  });

  test('returns undefined for a structurally equal but different catalog', () => {
    const ctx = makeStageContext();

    expect(
      enumSnapshotFor(ctx, [...ctx.origin.request.vessels]),
    ).toBeUndefined();
  });

  test('returns undefined for a context without a snapshot', () => {
    const ctx = makeStageContext({ enumSnapshot: undefined });

    expect(enumSnapshotFor(ctx, ctx.origin.request.vessels)).toBeUndefined();
  });
});
