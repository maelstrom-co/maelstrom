import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { readBoundedFile } from './lib/bounded-file.ts';
import {
  PACKED_MANIFEST_FILENAME,
  validatePackedManifest,
} from './lib/packed-manifest.ts';

const image =
  'node:24-bookworm@sha256:64af3819f9275802414d7cdc38c27e9d82bd564dec4d4da87d008255d36c63b4';

const build = `
ln -s /usr/local/bin/bun /home/node/bunx
export PATH="/home/node:$PATH"
git init -q workspace
cd workspace
git remote add origin https://github.com/maelstrom-co/maelstrom.git
git fetch --no-tags --depth=1 origin "$HEAD_SHA"
git checkout -q --detach FETCH_HEAD
[[ "$(git rev-parse HEAD)" == "$HEAD_SHA" ]]
bun install --frozen-lockfile
bun run nx release version "$PREVIEW_VERSION" --first-release --git-commit false --git-tag false
bun scripts/assert-registry-metadata.ts
bun run nx run-many -t build --projects='packages/*' --skip-nx-cache
bun scripts/publish-packages.ts --pack-to /home/node/tarballs
`;

export function previewContainerArgs(sha: string, version: string) {
  if (
    !/^[a-f0-9]{40}$/.test(sha) ||
    !/^0\.0\.0-pr\.\d+\.\d+\.\d+$/.test(version)
  )
    throw new Error('Expected a full PR commit and preview version');
  // No runner mounts, Actions environment, shared caches or authentication.
  return [
    'create',
    '--init',
    '--user',
    'node',
    '--workdir',
    '/home/node',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--env',
    'CI=true',
    '--env',
    'NX_NO_CLOUD=true',
    '--env',
    'NX_DAEMON=false',
    '--env',
    `HEAD_SHA=${sha}`,
    '--env',
    `PREVIEW_VERSION=${version}`,
    image,
    'bash',
    '-euo',
    'pipefail',
    '-c',
    build,
  ];
}

export function stagePreview(
  directory: string,
  version: string,
  output: string,
) {
  const manifest = readBoundedFile(
    join(directory, PACKED_MANIFEST_FILENAME),
    65_536,
  );
  const packages = validatePackedManifest(
    JSON.parse(manifest.toString('utf8')),
    version,
    directory,
  );
  // Only the validated files may reach upload-artifact, never the entire container output.
  mkdirSync(dirname(output), { recursive: true });
  mkdirSync(output);
  writeFileSync(join(output, PACKED_MANIFEST_FILENAME), manifest, {
    flag: 'wx',
  });
  for (const pkg of packages)
    copyFileSync(pkg.tarballPath, join(output, pkg.tarball));
}

export function buildPreview(
  sha: string,
  version: string,
  output: string,
  bun = process.execPath,
) {
  const id = execFileSync('docker', previewContainerArgs(sha, version), {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  }).trim();
  const marker = randomUUID();
  console.log(`::stop-commands::${marker}`);
  try {
    const run = (...args: string[]) =>
      execFileSync('docker', args, { stdio: ['ignore', 'inherit', 'inherit'] });
    run('cp', '-L', bun, `${id}:/usr/local/bin/bun`);
    run('start', '--attach', id);
    if (
      execFileSync('docker', ['wait', id], { encoding: 'utf8' }).trim() !== '0'
    )
      throw new Error('Preview build failed');
    const stage = mkdtempSync(join(tmpdir(), 'preview-packages-'));
    try {
      run('cp', `${id}:/home/node/tarballs/.`, stage);
      stagePreview(stage, version, output);
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  } finally {
    console.log(`\n::${marker}::`);
    execFileSync('docker', ['rm', '--force', id], { stdio: 'ignore' });
  }
}

if (import.meta.main) {
  const { HEAD_SHA, PREVIEW_VERSION, TARBALL_DIR } = process.env;
  if (!HEAD_SHA || !PREVIEW_VERSION || !TARBALL_DIR)
    throw new Error('Missing preview build inputs');
  buildPreview(HEAD_SHA, PREVIEW_VERSION, TARBALL_DIR);
}
