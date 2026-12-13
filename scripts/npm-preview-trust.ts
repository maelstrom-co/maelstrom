import { execFileSync, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';

import { PACKED_PACKAGE_NAMES } from './lib/packed-manifest.ts';
import { DEFAULT_REGISTRY } from './lib/registry.ts';
import { listPublishablePackages } from './lib/workspace-packages.ts';

const repository = 'maelstrom-co/maelstrom';
const workflow = 'publish-pr.yml';
const environment = 'production';

export function readPublishers(
  name: string,
  read: () => { status: number | null; stdout: string },
  authenticate?: () => void,
) {
  let result = read();
  if (
    result.status !== 0 &&
    /"code"\s*:\s*"EOTP"/.test(result.stdout) &&
    authenticate
  ) {
    authenticate();
    result = read();
  }
  if (result.status !== 0)
    throw new Error(
      `${name}: could not read trusted publishers. Check npm login and 2FA.`,
    );
  return result.stdout;
}

function list(name: string) {
  const args = ['trust', 'list', name, '--registry', DEFAULT_REGISTRY];
  return readPublishers(
    name,
    () =>
      spawnSync('npm', [...args, '--json'], {
        encoding: 'utf8',
        stdio: ['inherit', 'pipe', 'inherit'],
      }),
    process.stdin.isTTY && process.stdout.isTTY
      ? () => {
          // npm only opens its 2FA prompt when both streams are terminals.
          console.log(
            'Approve the npm prompt and select the five-minute window for the batch.',
          );
          execFileSync('npm', args, { stdio: 'inherit' });
        }
      : undefined,
  );
}

function add(name: string) {
  execFileSync(
    'npm',
    [
      'trust',
      'github',
      name,
      '--repository',
      repository,
      '--file',
      workflow,
      '--environment',
      environment,
      '--allow-publish',
      '--yes',
      '--registry',
      DEFAULT_REGISTRY,
    ],
    { stdio: 'inherit' },
  );
}

function hasPreview(name: string, output: string): boolean {
  // npm 12.2 prints one pretty-printed JSON object per connection.
  const entries = output.trim() ? output.trim().split(/(?<=})\s+(?=\{)/) : [];
  let found = false;
  for (const entry of entries) {
    const item = JSON.parse(entry);
    if (
      !item?.type ||
      !item.id ||
      (item.type === 'github' && (!item.repository || !item.file))
    )
      throw new Error(`${name}: unexpected npm trust output`);
    if (
      item.type !== 'github' ||
      item.repository !== repository ||
      item.file !== workflow
    )
      continue;
    if (
      item.environment !== environment ||
      !Array.isArray(item.permissions) ||
      !item.permissions.includes('createPackage')
    )
      throw new Error(`${name}: review the existing preview publisher on npm`);
    found = true;
  }
  return found;
}

export async function configurePreviewPublishers(
  names: readonly string[],
  apply: boolean,
  npm = { list, add },
) {
  if (
    names.length !== PACKED_PACKAGE_NAMES.length ||
    !PACKED_PACKAGE_NAMES.every((name) => names.includes(name))
  )
    throw new Error(
      'Workspace package set differs from the trusted publisher manifest. Check out the complete workspace.',
    );
  const missing = PACKED_PACKAGE_NAMES.filter(
    (name) => !hasPreview(name, npm.list(name)),
  );
  if (apply) {
    for (const [index, name] of missing.entries()) {
      if (index) await delay(2000);
      npm.add(name);
      if (!hasPreview(name, npm.list(name)))
        throw new Error(
          `${name}: npm did not confirm the new preview publisher`,
        );
    }
  }
  return missing;
}

if (import.meta.main) {
  const {
    values: { apply },
  } = parseArgs({
    options: { apply: { type: 'boolean', default: false } },
  });
  const help = execFileSync('npm', ['trust', 'github', '--help'], {
    encoding: 'utf8',
  });
  if (!help.includes('--allow-publish'))
    throw new Error('Use npm 12.2.0 for trusted publisher permissions');
  const names = listPublishablePackages().map((pkg) => pkg.name);
  if (!names.length) throw new Error('Run from the workspace root');
  const missing = await configurePreviewPublishers(names, apply);
  if (missing.length) console.log(apply ? 'Added' : 'Missing', missing);
  if (!apply && missing.length) process.exitCode = 1;
  else console.log(`Found preview publishers for ${names.length} packages.`);
}
