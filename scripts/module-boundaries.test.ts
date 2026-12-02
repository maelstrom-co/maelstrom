import { describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const root = resolve(import.meta.dir, '..');
const boundaryRule = '@nx(enforce-module-boundaries)';

describe('module boundary lint rule', () => {
  test('rejects an app importing another app and accepts it once removed', () => {
    const probe = join(
      root,
      'apps/www/src',
      `boundary-probe-${randomUUID()}.ts`,
    );
    try {
      writeFileSync(
        probe,
        "export { docsSourceRef } from '../../docs/src/lib/docs-build-info.ts';\n",
      );
      expect(boundaryDiagnostics(probe, '.oxlintrc.json')).toEqual([
        'Projects cannot be imported by a relative or absolute path, and must begin with a npm scope',
      ]);

      writeFileSync(probe, "import '@maelstrom-co/client';\n");
      expect(boundaryDiagnostics(probe, '.oxlintrc.json')).toEqual([]);
    } finally {
      rmSync(probe, { force: true });
    }
  });

  test('server packages inherit the rule and reject tool imports', () => {
    const packageRoot = 'packages/realtime-openai-server';
    const probe = join(
      root,
      packageRoot,
      'src',
      `boundary-probe-${randomUUID()}.ts`,
    );
    try {
      writeFileSync(
        probe,
        "import '@maelstrom-co/scripts/rate-limit-contract';\n",
      );
      expect(
        boundaryDiagnostics(probe, join(packageRoot, '.oxlintrc.json')),
      ).toEqual([
        'A project tagged with "type:package" can only depend on libs tagged with "type:package"',
      ]);

      writeFileSync(probe, "import '@maelstrom-co/protocol';\n");
      expect(
        boundaryDiagnostics(probe, join(packageRoot, '.oxlintrc.json')),
      ).toEqual([]);
    } finally {
      rmSync(probe, { force: true });
    }
  });
});

function boundaryDiagnostics(file: string, config: string): string[] {
  const run = Bun.spawnSync(
    [
      process.execPath,
      join(root, 'node_modules/oxlint/bin/oxlint'),
      '--config',
      config,
      '--format',
      'json',
      relative(root, file),
    ],
    { cwd: root },
  );
  const report = JSON.parse(run.stdout.toString()) as {
    diagnostics: { code: string; message: string }[];
  };
  return report.diagnostics
    .filter((diagnostic) => diagnostic.code === boundaryRule)
    .map((diagnostic) => diagnostic.message);
}
