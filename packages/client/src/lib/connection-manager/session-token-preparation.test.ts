import { expect, mock, test } from 'bun:test';

import { prepareSessionToken } from '../../index.js';

test('one explicit preparation has shared consumers, while another invocation is a new intent', async () => {
  const callback = mock(async ({ sessionId }: { sessionId: string }) => ({
    sessionId,
    token: 'a.eyJqdGkiOiJncmFudC0xIn0.c',
    expiresAt: Date.now() + 60_000,
  }));
  const prepared = prepareSessionToken(
    { sessionId: ' exact/é\ud800 ', operation: 'create' },
    callback,
  );
  const [first, second] = await Promise.all([prepared, prepared]);
  expect(first).toBe(second);
  expect(Object.isFrozen(first)).toBe(true);
  expect(callback).toHaveBeenCalledTimes(1);
  expect(callback).toHaveBeenCalledWith({
    sessionId: ' exact/é\ud800 ',
    operation: 'create',
  });
  await prepareSessionToken(
    { sessionId: first.sessionId, operation: 'renew' },
    callback,
  );
  expect(callback).toHaveBeenCalledTimes(2);
});
