import { parseArgs } from 'node:util';

import { createTypeSafeClient } from '@maelstrom-co/planner-jev/_internal';

import { TYPESAFE_ENV, typesafeSettings } from '../jev/typesafe-settings.js';
import { LIGHT_TIER_INTENTS } from './fixtures/light-tier-intents.js';
import { loadShopVessels } from './fixtures/shop-vessels.js';
import { idealAsk } from './ideal-ask.js';
import { formatKeepLayoutReport } from './report.js';
import { runKeepLayoutEval } from './run.js';

/** The light-tier CLI usage line. */
export const KEEP_LAYOUT_USAGE =
  'Usage: eval-keep-layout [--stub] [--case <id>]... [--timeout-ms <ms>]';

/**
 * Runs the light-tier eval on the `/shop` intents and writes the report.
 * `--stub` answers with the scripted ideal Ask and needs no keys. Without
 * it the TypeSafe client reads `TYPESAFE_API_KEY` and `JEV_MODEL` from
 * `env`. `--case` limits the run to the named intents and `--timeout-ms`
 * overrides the planner's per-call decision timeout.
 *
 * @returns The exit code: 0 after a report, 1 for a usage error or when
 * every intent ended in an error, 2 when a live run misses a required
 * variable.
 */
export async function runKeepLayoutCli(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  write: (text: string) => void,
): Promise<number> {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...args],
      options: {
        stub: { type: 'boolean', default: false },
        case: { type: 'string', multiple: true, default: [] },
        'timeout-ms': { type: 'string' },
      },
      strict: true,
    }));
  } catch (error) {
    write(
      `${error instanceof Error ? error.message : String(error)}\n${KEEP_LAYOUT_USAGE}`,
    );
    return 1;
  }
  const timeoutMs =
    values['timeout-ms'] === undefined
      ? undefined
      : Number(values['timeout-ms']);
  if (
    timeoutMs !== undefined &&
    !(
      Number.isInteger(timeoutMs) &&
      timeoutMs > 0 &&
      timeoutMs <= MAX_TIMEOUT_MS
    )
  ) {
    write(
      `--timeout-ms must be a whole number from 1 to ${MAX_TIMEOUT_MS}\n${KEEP_LAYOUT_USAGE}`,
    );
    return 1;
  }
  const unknown = values.case.filter(
    (id) => !LIGHT_TIER_INTENTS.some((entry) => entry.id === id),
  );
  if (unknown.length > 0) {
    write(`unknown case ${unknown.join(', ')}\n${KEEP_LAYOUT_USAGE}`);
    return 1;
  }
  const cases =
    values.case.length === 0
      ? LIGHT_TIER_INTENTS
      : LIGHT_TIER_INTENTS.filter((entry) => values.case.includes(entry.id));

  let mode =
    'scripted ideal answers, no model calls: the figures say nothing about Jev';
  let askFor = idealAsk;
  if (!values.stub) {
    const missing = TYPESAFE_ENV.filter((name) => !env[name]?.trim());
    if (missing.length > 0) {
      write(`live mode needs ${missing.join(' and ')}, or pass --stub`);
      return 2;
    }
    const settings = typesafeSettings({
      apiKey: env.TYPESAFE_API_KEY?.trim(),
      model: env.JEV_MODEL?.trim(),
    })();
    const ask = createTypeSafeClient(settings);
    mode = `live TypeSafe Jev ${settings.model}`;
    askFor = () => ask;
  }

  const rows = await runKeepLayoutEval({
    cases,
    vessels: await loadShopVessels(),
    askFor,
    ...(timeoutMs !== undefined && { timeoutMs }),
  });
  write(formatKeepLayoutReport(rows, mode));
  return rows.every((row) => row.outcome.kind === 'error') ? 1 : 0;
}

const MAX_TIMEOUT_MS = 2_147_483_647;
