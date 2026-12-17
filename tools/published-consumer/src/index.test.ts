import { expect, test } from 'bun:test';
import { readdir } from 'node:fs/promises';

import { publishedTemplatesDirectory } from './index';

test('the published templates directory holds the consumer templates', async () => {
  expect((await readdir(publishedTemplatesDirectory)).sort()).toEqual([
    'bun.lock.template',
    'package.json.template',
    'tsconfig.json.template',
  ]);
});
