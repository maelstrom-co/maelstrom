import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { listWorkspacePackages } from './workspace-packages.ts';

const tempDirs: string[] = [];

afterEach(() => {
  mock.restore();
  for (const dir of tempDirs.splice(0))
    rmSync(dir, { force: true, recursive: true });
});

describe('listWorkspacePackages', () => {
  it('reads a bare directory workspace entry as one package without warning', () => {
    const cwd = workspace(['packages/*', 'scripts'], {
      'packages/example': { name: '@maelstrom-co/example', version: '1.0.0' },
      scripts: {
        name: '@maelstrom-co/scripts',
        version: '0.0.0',
        private: true,
      },
    });
    const warn = spyOn(console, 'warn').mockImplementation(() => {});

    const packages = listWorkspacePackages(cwd);

    expect(warn).not.toHaveBeenCalled();
    expect(
      packages.map(({ name, isPrivate, dir }) => ({ name, isPrivate, dir })),
    ).toEqual([
      {
        name: '@maelstrom-co/example',
        isPrivate: false,
        dir: join(cwd, 'packages/example'),
      },
      {
        name: '@maelstrom-co/scripts',
        isPrivate: true,
        dir: join(cwd, 'scripts'),
      },
    ]);
  });

  it('still warns about a glob it cannot expand', () => {
    const cwd = workspace(['packages/**'], {
      'packages/example': { name: '@maelstrom-co/example', version: '1.0.0' },
    });
    const warn = spyOn(console, 'warn').mockImplementation(() => {});

    expect(listWorkspacePackages(cwd)).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      '::warning::Workspace glob "packages/**" is not of the form "<dir>/*" and was not scanned for packages.',
    );
  });
});

function workspace(
  workspaces: string[],
  manifests: Record<string, Record<string, unknown>>,
): string {
  const cwd = mkdtempSync(join(tmpdir(), 'workspace-packages-'));
  tempDirs.push(cwd);
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ workspaces }));
  for (const [dir, manifest] of Object.entries(manifests)) {
    mkdirSync(join(cwd, dir), { recursive: true });
    writeFileSync(join(cwd, dir, 'package.json'), JSON.stringify(manifest));
  }
  return cwd;
}
