import { expect, test } from 'bun:test';
import { readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';

import { promptLibraryDirectory, promptLibraryRepositoryPath } from './index';

test('the prompt library directory holds the canonical prompt sources', async () => {
  const names = await readdir(promptLibraryDirectory);
  expect(names).toContain('maelstrom-project-onboarding.md');
  expect(names.every((name) => name.endsWith('.md'))).toBe(true);
});

test('the repository path names the prompt library directory', () => {
  const repositoryRoot = join(import.meta.dir, '../../..');
  expect(relative(repositoryRoot, promptLibraryDirectory)).toBe(
    promptLibraryRepositoryPath,
  );
});
