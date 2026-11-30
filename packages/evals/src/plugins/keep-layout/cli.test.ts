import { describe, expect, test } from 'bun:test';

import { KEEP_LAYOUT_USAGE, runKeepLayoutCli } from './cli.js';
import { LIGHT_TIER_INTENTS } from './fixtures/light-tier-intents.js';

async function run(
  args: readonly string[],
  env: Record<string, string | undefined> = {},
) {
  const output: string[] = [];
  const code = await runKeepLayoutCli(args, env, (text) => output.push(text));
  return { code, output: output.join('\n') };
}

describe('runKeepLayoutCli', () => {
  test('--stub reports every intent without keys', async () => {
    const { code, output } = await run(['--stub']);
    expect(code).toBe(0);
    expect(output).toContain(
      'Light-tier eval: 30 intents, scripted ideal answers',
    );
    for (const entry of LIGHT_TIER_INTENTS) expect(output).toContain(entry.id);
    expect(output).toContain(
      'light correct         20/20 light-expected intents',
    );
  });

  test('--case limits the run to the named intents', async () => {
    const { code, output } = await run([
      '--stub',
      '--case',
      'empty-cart',
      '--case',
      'hide-checkout',
    ]);
    expect(code).toBe(0);
    expect(output).toContain('Light-tier eval: 2 intents');
  });

  test('a live run without TypeSafe settings exits 2 and names them', async () => {
    const { code, output } = await run([], { TYPESAFE_API_KEY: ' ' });
    expect(code).toBe(2);
    expect(output).toBe(
      'live mode needs TYPESAFE_API_KEY and JEV_MODEL, or pass --stub',
    );
  });

  test('usage errors exit 1 with the usage line', async () => {
    for (const args of [
      ['--unknown'],
      ['--stub', '--case', 'no-such-case'],
      ['--stub', '--timeout-ms', '0'],
    ]) {
      const { code, output } = await run(args);
      expect(code).toBe(1);
      expect(output).toContain(KEEP_LAYOUT_USAGE);
    }
  });
});
