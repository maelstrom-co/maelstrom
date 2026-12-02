import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  promptLibraryDirectory,
  promptLibraryRepositoryPath,
} from '@maelstrom-co/prompt-library';

import { comparePromptSets } from './compare';
import { loadPromptLibrary } from './library';

// Revisions from before the library moved keep their prompts at the earlier
// path, so version checks still compare a base on either side of the move.
const promptLibraryRepositoryPaths = [
  promptLibraryRepositoryPath,
  'apps/docs/prompts/library',
];

/** Checks prompt sources at exact base/head revisions and exits nonzero on violations. */
export async function checkPromptVersions(
  base: string,
  head: string,
  cwd = process.cwd(),
): Promise<void> {
  const repositoryRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], {
    cwd,
    encoding: 'utf8',
  }).trim();
  const temporary = await mkdtemp(join(tmpdir(), 'maelstrom-prompts-'));
  try {
    const baseDir = join(temporary, 'base');
    const headDir = join(temporary, 'head');
    await Promise.all([
      extractPromptTree(base, baseDir, repositoryRoot),
      extractPromptTree(head, headDir, repositoryRoot),
    ]);
    const [before, after] = await Promise.all([
      loadPromptLibrary(baseDir),
      loadPromptLibrary(headDir),
    ]);
    const errors = comparePromptSets(before, after);
    if (errors.length) throw new Error(errors.join('\n'));
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

async function extractPromptTree(
  revision: string,
  directory: string,
  cwd: string,
): Promise<void> {
  await mkdir(directory, { recursive: true });
  const resolved = execFileSync(
    'git',
    ['rev-parse', '--verify', `${revision}^{commit}`],
    { cwd, encoding: 'utf8' },
  ).trim();
  const listing = execFileSync(
    'git',
    [
      'ls-tree',
      '-r',
      '--name-only',
      resolved,
      '--',
      ...promptLibraryRepositoryPaths,
    ],
    { cwd, encoding: 'utf8' },
  );
  const names = listing.split('\n').filter((name) => name.endsWith('.md'));
  const library = singlePopulatedLibraryPath(names, revision);
  await Promise.all(
    names.map(async (name) => {
      const path = join(directory, name.slice(library.length + 1));
      await mkdir(dirname(path), { recursive: true });
      const contents = execFileSync('git', ['show', `${resolved}:${name}`], {
        cwd,
        encoding: 'utf8',
      });
      await writeFile(path, contents);
    }),
  );
}

/** Runs the prompt check CLI for a PR's immutable base and head commit SHAs. */
export async function main(args = process.argv.slice(2)): Promise<void> {
  if (args.length === 0) {
    await loadPromptLibrary(promptLibraryDirectory);
    process.stdout.write('Prompt source schema check passed.\n');
    return;
  }
  const [base, head] = args;
  if (!base || !head || args.length !== 2)
    throw new Error('usage: bun run prompts:check [<base-sha> <head-sha>]');
  await checkPromptVersions(base, head);
  process.stdout.write('Prompt source schema and version check passed.\n');
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  main().catch((error: unknown) => {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  });
}

function singlePopulatedLibraryPath(
  names: readonly string[],
  revision: string,
): string {
  const populated = promptLibraryRepositoryPaths.filter((path) =>
    names.some((name) => name.startsWith(`${path}/`)),
  );
  if (populated.length > 1)
    throw new Error(
      `Revision ${revision} has prompts in more than one prompt library path: ${populated.join(', ')}`,
    );
  return populated[0] ?? promptLibraryRepositoryPath;
}
