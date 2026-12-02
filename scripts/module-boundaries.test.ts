import { describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';

const root = resolve(import.meta.dir, '..');
const boundaryRule = '@nx(enforce-module-boundaries)';
const typeTags = ['type:app', 'type:package', 'type:tool', 'type:root'];
const probeTimeout = 30_000;

describe('module boundary lint rule', () => {
  test(
    'rejects an app importing another app and accepts it once removed',
    () => {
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
        expect(boundaryDiagnostics(probe, '.oxlintrc.json')).toEqual({
          exitCode: 1,
          messages: [
            'Projects cannot be imported by a relative or absolute path, and must begin with a npm scope',
          ],
        });

        writeFileSync(probe, "import '@maelstrom-co/client';\n");
        expect(boundaryDiagnostics(probe, '.oxlintrc.json')).toEqual({
          exitCode: 0,
          messages: [],
        });
      } finally {
        rmSync(probe, { force: true });
      }
    },
    probeTimeout,
  );

  test(
    'server packages inherit the rule and reject tool imports',
    () => {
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
        ).toEqual({
          exitCode: 1,
          messages: [
            'A project tagged with "type:package" can only depend on libs tagged with "type:package"',
          ],
        });

        writeFileSync(probe, "import '@maelstrom-co/protocol';\n");
        expect(
          boundaryDiagnostics(probe, join(packageRoot, '.oxlintrc.json')),
        ).toEqual({ exitCode: 0, messages: [] });
      } finally {
        rmSync(probe, { force: true });
      }
    },
    probeTimeout,
  );

  test('every project carries exactly one type tag and published packages are type:package', () => {
    const projects = projectGraphNodes();
    expect(
      projects
        .filter(
          ({ tags }) =>
            tags.filter((tag) => tag.startsWith('type:')).length !== 1 ||
            !tags.some((tag) => typeTags.includes(tag)),
        )
        .map(({ name, tags }) => `${name}: ${JSON.stringify(tags)}`),
    ).toEqual([]);

    const tagsByRoot = new Map(projects.map(({ root, tags }) => [root, tags]));
    const publishedRoots = readdirSync(join(root, 'packages'), {
      withFileTypes: true,
    })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `packages/${entry.name}`)
      .filter((packageRoot) => {
        const manifest = JSON.parse(
          readFileSync(join(root, packageRoot, 'package.json'), 'utf8'),
        ) as { private?: boolean };
        return manifest.private !== true;
      });
    expect(publishedRoots.length).toBeGreaterThan(0);
    expect(
      publishedRoots
        .filter(
          (packageRoot) =>
            !tagsByRoot.get(packageRoot)?.includes('type:package'),
        )
        .map(
          (packageRoot) =>
            `${packageRoot}: ${JSON.stringify(tagsByRoot.get(packageRoot))}`,
        ),
    ).toEqual([]);
  }, 60_000);
});

function boundaryDiagnostics(
  file: string,
  config: string,
): { exitCode: number; messages: string[] } {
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
  const stdout = run.stdout.toString();
  let report: { diagnostics: { code: string; message: string }[] };
  try {
    report = JSON.parse(stdout) as typeof report;
  } catch {
    throw new Error(
      `Oxlint exited ${run.exitCode} without a JSON report.\nstdout:\n${stdout}\nstderr:\n${run.stderr.toString()}`,
    );
  }
  return {
    exitCode: run.exitCode,
    messages: report.diagnostics
      .filter((diagnostic) => diagnostic.code === boundaryRule)
      .map((diagnostic) => diagnostic.message),
  };
}

function projectGraphNodes(): { name: string; root: string; tags: string[] }[] {
  // Nx exits before draining a pipe, so the graph goes to a file.
  const outputDirectory = mkdtempSync(join(tmpdir(), 'module-boundaries-'));
  const outputPath = join(outputDirectory, 'graph.json');
  try {
    const run = Bun.spawnSync(
      ['bunx', '--no-install', 'nx', 'graph', `--file=${outputPath}`],
      {
        cwd: root,
        env: {
          ...process.env,
          NX_DAEMON: 'false',
          NX_ISOLATE_PLUGINS: 'false',
          NX_NO_CLOUD: 'true',
        },
      },
    );
    if (run.exitCode !== 0)
      throw new Error(run.stderr.toString() || run.stdout.toString());
    const graph = JSON.parse(readFileSync(outputPath, 'utf8')) as {
      graph: {
        nodes: Record<string, { data: { root: string; tags?: string[] } }>;
      };
    };
    return Object.entries(graph.graph.nodes).map(([name, node]) => ({
      name,
      root: node.data.root,
      tags: node.data.tags ?? [],
    }));
  } finally {
    rmSync(outputDirectory, { recursive: true, force: true });
  }
}
