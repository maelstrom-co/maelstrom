import { afterEach, expect, test } from 'bun:test';
import {
  access,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { installPackedConsumer, type PackageAuditInput } from './audit';

const repositoryRoot = join(import.meta.dir, '../..');
const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((root) => rm(root, { recursive: true })),
  );
});

function run(command: string[], cwd: string) {
  return Bun.spawnSync(command, { cwd, stderr: 'pipe', stdout: 'pipe' });
}

function expectSuccess(result: Bun.SyncSubprocess<'pipe', 'pipe'>): void {
  expect(
    result.exitCode,
    `${result.stdout.toString()}\n${result.stderr.toString()}`,
  ).toBe(0);
}

async function packPackage(
  name: string,
  directory: string,
  root: string,
): Promise<PackageAuditInput> {
  const destination = join(root, name.replaceAll('/', '-'));
  await mkdir(destination, { recursive: true });
  expectSuccess(
    run(
      [
        process.execPath,
        'pm',
        'pack',
        '--ignore-scripts',
        '--destination',
        destination,
      ],
      directory,
    ),
  );
  const tarballs = (await readdir(destination)).filter((file) =>
    file.endsWith('.tgz'),
  );
  expect(tarballs).toHaveLength(1);
  return { name, tarball: join(destination, tarballs[0]) };
}

async function packDevelopmentBuiltReact(
  root: string,
): Promise<PackageAuditInput> {
  const developmentOutput = join(root, 'react-development-dist');
  const developmentBuild = Bun.spawnSync(
    [
      join(repositoryRoot, 'node_modules/.bin/vite'),
      'build',
      '--outDir',
      developmentOutput,
      '--emptyOutDir',
    ],
    {
      cwd: join(repositoryRoot, 'packages/react'),
      env: { ...process.env, NODE_ENV: 'development' },
      stderr: 'pipe',
      stdout: 'pipe',
    },
  );
  expectSuccess(developmentBuild);

  const workspacePack = await packPackage(
    '@maelstrom-co/react',
    join(repositoryRoot, 'packages/react'),
    join(root, 'react-workspace-pack'),
  );
  const staging = join(root, 'react-staging');
  await mkdir(staging, { recursive: true });
  expectSuccess(
    run(['tar', '-xzf', workspacePack.tarball, '-C', staging], root),
  );
  const stagedPackage = join(staging, 'package');
  await rm(join(stagedPackage, 'dist'), { recursive: true, force: true });
  await rename(developmentOutput, join(stagedPackage, 'dist'));
  return packPackage('@maelstrom-co/react', stagedPackage, root);
}

// Run through `nx test public-api-docs` so protocol, client and connectors are
// rebuilt before their dist folders are packed.
test('packed React keeps testing exports private and renders with production React', async () => {
  const root = await mkdtemp(join(tmpdir(), 'react-packed-surface-'));
  temporaryRoots.push(root);

  const packages = await Promise.all([
    packPackage(
      '@maelstrom-co/protocol',
      join(repositoryRoot, 'packages/protocol'),
      root,
    ),
    packPackage(
      '@maelstrom-co/client',
      join(repositoryRoot, 'packages/client'),
      root,
    ),
    packPackage(
      '@maelstrom-co/connectors',
      join(repositoryRoot, 'packages/connectors'),
      root,
    ),
    packDevelopmentBuiltReact(root),
  ]);
  const consumerRoot = join(root, 'consumer');
  expect((await installPackedConsumer(packages, consumerRoot)).errors).toEqual(
    [],
  );

  const installedReact = join(consumerRoot, 'node_modules/@maelstrom-co/react');
  const manifest = JSON.parse(
    await readFile(join(installedReact, 'package.json'), 'utf8'),
  ) as { exports: Record<string, unknown> };
  expect(Object.keys(manifest.exports)).not.toContain('./dist/lib/warn-once');

  const rootDeclaration = await readFile(
    join(installedReact, 'dist/index.d.ts'),
    'utf8',
  );
  const testingDeclaration = await readFile(
    join(installedReact, 'dist/_testing.d.ts'),
    'utf8',
  );
  expect(rootDeclaration).not.toContain('warnOnce');
  expect(rootDeclaration).not.toContain('resetWarnings');
  expect(testingDeclaration).toContain('resetWarnings');
  expect(testingDeclaration).not.toContain('warnOnce');

  await access(join(installedReact, 'dist/lib/warn-once.d.ts'));

  await writeFile(
    join(consumerRoot, 'surface.mjs'),
    `const root = await import('@maelstrom-co/react');\nconst testing = await import('@maelstrom-co/react/_testing');\nconsole.log(JSON.stringify({ rootWarnOnce: 'warnOnce' in root, rootResetWarnings: 'resetWarnings' in root, testingKeys: Object.keys(testing) }));\n`,
  );
  const runtimeSurface = run(
    [process.execPath, 'run', 'surface.mjs'],
    consumerRoot,
  );
  expectSuccess(runtimeSurface);
  expect(JSON.parse(runtimeSurface.stdout.toString())).toEqual({
    rootWarnOnce: false,
    rootResetWarnings: false,
    testingKeys: ['resetWarnings'],
  });

  const deepSpecifier = '@maelstrom-co/react/dist/lib/warn-once';
  const node = Bun.which('node');
  expect(node).not.toBeNull();
  const happyDom = createRequire(
    join(repositoryRoot, 'packages/react/package.json'),
  ).resolve('happy-dom');
  await writeFile(
    join(consumerRoot, 'production-dom.mjs'),
    `import { Window } from '${pathToFileURL(happyDom).href}';
globalThis.window = new Window({ url: 'http://localhost/' });
globalThis.document = window.document;
`,
  );
  await writeFile(
    join(consumerRoot, 'production-render.mjs'),
    `import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { createMaelstrom } from '@maelstrom-co/react';
const m = createMaelstrom({ vessels: [] });
const connector = { capabilities: { voice: false, streaming: false, stateful: false }, connect: async () => {}, disconnect: async () => {}, subscribe: () => () => {}, process: async () => { throw Error('unexpected request'); }, addAssistantMessage: async () => {}, getHistory: async () => [], sendInput: async () => { throw Error('unexpected agent input'); }, onEvent: () => () => {} };
const container = document.createElement('div');document.body.append(container);
const errors = [];
const root = createRoot(container, { onUncaughtError: error => errors.push(String(error)) });
root.render(createElement(m.Provider, { connector }, createElement('span', null, 'Production SDK rendered')));
for (let attempt = 0; attempt < 100 && container.textContent !== 'Production SDK rendered'; attempt++) await new Promise(resolve => setTimeout(resolve, 10));
const rendered = container.textContent === 'Production SDK rendered';
root.unmount();window.close();
console.log(JSON.stringify({ rendered, errors }));
`,
  );
  const productionRender = Bun.spawnSync(
    [node!, '--import', './production-dom.mjs', 'production-render.mjs'],
    {
      cwd: consumerRoot,
      env: { ...process.env, NODE_ENV: 'production' },
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );
  expectSuccess(productionRender);
  expect(JSON.parse(productionRender.stdout.toString())).toEqual({
    rendered: true,
    errors: [],
  });
  const runtimeDeepImport = run(
    [
      node!,
      '--input-type=module',
      '--eval',
      `await import('${deepSpecifier}')`,
    ],
    consumerRoot,
  );
  expect(runtimeDeepImport.exitCode).not.toBe(0);
  expect(runtimeDeepImport.stderr.toString()).toContain(
    'ERR_PACKAGE_PATH_NOT_EXPORTED',
  );

  await writeFile(
    join(consumerRoot, 'deep-import.ts'),
    `import { warnOnce } from '${deepSpecifier}';\nvoid warnOnce;\n`,
  );
  await writeFile(
    join(consumerRoot, 'deep-import-tsconfig.json'),
    `${JSON.stringify(
      {
        compilerOptions: {
          module: 'ESNext',
          moduleResolution: 'Bundler',
          noEmit: true,
          strict: true,
          target: 'ES2022',
        },
        files: ['deep-import.ts'],
      },
      null,
      2,
    )}\n`,
  );
  const typeDeepImport = run(
    [
      join(repositoryRoot, 'node_modules/.bin/tsc'),
      '-p',
      'deep-import-tsconfig.json',
    ],
    consumerRoot,
  );
  expect(typeDeepImport.exitCode).not.toBe(0);
  const typeOutput = `${typeDeepImport.stdout.toString()}\n${typeDeepImport.stderr.toString()}`;
  expect(typeOutput).toContain('TS2307');
  expect(typeOutput).toContain(deepSpecifier);
}, 300_000);
