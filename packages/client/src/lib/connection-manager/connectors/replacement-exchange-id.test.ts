import { expect, test } from 'bun:test';

import {
  isReplacementExchangeId,
  reserveReplacementExchangeId,
} from './replacement-exchange-id.js';

test.each(['1', '9', '10', '9007199254740990', '9007199254740991'])(
  'canonical exchange correlation round-trips exactly: %s',
  (value) => {
    expect(isReplacementExchangeId(value)).toBe(true);
    expect(reserveReplacementExchangeId(Number(value))?.exchangeId).toBe(value);
  },
);

test.each(
  [
    undefined,
    null,
    1,
    {},
    [],
    '',
    '0',
    '00',
    '01',
    '+1',
    '-1',
    '1.0',
    '.1',
    '1e3',
    ' 1',
    '1 ',
    '1\n',
    '\t1',
    '9007199254740992',
    '9999999999999999',
    '10000000000000000',
    'Infinity',
    'NaN',
    '١',
    '1'.repeat(1000),
  ].map((value) => ({ value })),
)('invalid exchange correlation fails closed: %j', ({ value }) => {
  expect(isReplacementExchangeId(value)).toBe(false);
});

test('reservation includes the safe-integer boundary once, then remains exhausted without wrap', () => {
  expect(reserveReplacementExchangeId(1)).toEqual({ exchangeId: '1', next: 2 });
  const penultimate = reserveReplacementExchangeId(9007199254740990);
  expect(penultimate).toEqual({
    exchangeId: '9007199254740990',
    next: 9007199254740991,
  });
  const last = reserveReplacementExchangeId(penultimate?.next ?? null);
  expect(last).toEqual({ exchangeId: '9007199254740991', next: null });
  expect(Object.isFrozen(last)).toBe(true);
  for (let retry = 0; retry < 100; retry++) {
    expect(reserveReplacementExchangeId(last?.next ?? null)).toBeNull();
  }
});

test.each([0, -0, -1, 0.5, NaN, Infinity, -Infinity, 9007199254740992])(
  'invalid allocator state cannot allocate or wrap: %s',
  (next) => expect(reserveReplacementExchangeId(next)).toBeNull(),
);
