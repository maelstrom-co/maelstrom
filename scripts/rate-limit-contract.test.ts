import { expect, test } from 'bun:test';

test('keeps the rate limit contract free of imports', async () => {
  const source = await Bun.file(
    new URL('./rate-limit-contract.ts', import.meta.url),
  ).text();

  expect(source).not.toMatch(/from ['"]/);
});
