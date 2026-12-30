import { runKeepLayoutCli } from '../plugins/keep-layout/cli.js';

process.exitCode = await runKeepLayoutCli(
  process.argv.slice(2),
  process.env,
  (text) => process.stdout.write(`${text}\n`),
);
