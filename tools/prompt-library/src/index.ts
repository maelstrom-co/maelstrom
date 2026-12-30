import { fileURLToPath } from 'node:url';

export const promptLibraryDirectory = fileURLToPath(
  new URL('../prompts/', import.meta.url),
);

export const promptLibraryRepositoryPath = 'tools/prompt-library/prompts';
