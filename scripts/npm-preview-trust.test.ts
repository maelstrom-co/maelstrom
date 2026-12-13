import { expect, test } from 'bun:test';

import { PACKED_PACKAGE_NAMES } from './lib/packed-manifest.ts';
import {
  configurePreviewPublishers,
  readPublishers,
} from './npm-preview-trust.ts';

const client = '@maelstrom-co/client';
const engine = '@maelstrom-co/engine';
const preview = {
  id: 'preview',
  type: 'github',
  repository: 'maelstrom-co/maelstrom',
  file: 'publish-pr.yml',
  environment: 'production',
  permissions: ['createPackage'],
};
const release = JSON.stringify({
  ...preview,
  id: 'stable',
  file: 'release.yml',
});
const both = release + '\n\n' + JSON.stringify(preview, null, 2);

test('a stable publisher alone cannot authorize previews and an audit never grants access', async () => {
  const added: string[] = [];
  const missing = await configurePreviewPublishers(
    PACKED_PACKAGE_NAMES,
    false,
    {
      list: (name) => (name === client ? release : both),
      add: (name) => added.push(name),
    },
  );
  expect(missing).toEqual([client]);
  expect(added).toEqual([]);
});

test('a retry only adds the remaining preview publisher', async () => {
  const added: string[] = [];
  const npm = {
    list: (name: string) =>
      name !== engine || added.includes(name) ? both : release,
    add: (name: string) => added.push(name),
  };
  await configurePreviewPublishers(PACKED_PACKAGE_NAMES, true, npm);
  await configurePreviewPublishers(PACKED_PACKAGE_NAMES, true, npm);
  expect(added).toEqual([engine]);
});

test('incompatible or unreadable settings stop the whole batch before the first grant', async () => {
  for (const item of [
    { ...preview, environment: 'staging' },
    { ...preview, permissions: ['createStagedPackage'] },
    { error: 'Unauthorized' },
  ]) {
    const added: string[] = [];
    await expect(
      configurePreviewPublishers(PACKED_PACKAGE_NAMES, true, {
        list: (name) => (name === engine ? JSON.stringify(item) : release),
        add: (name) => added.push(name),
      }),
    ).rejects.toThrow(engine);
    expect(added).toEqual([]);
  }
});

test('a successful command without a matching publisher stops further grants', async () => {
  const added: string[] = [];
  await expect(
    configurePreviewPublishers(PACKED_PACKAGE_NAMES, true, {
      list: () => release,
      add: (name) => added.push(name),
    }),
  ).rejects.toThrow(client);
  expect(added).toEqual([client]);
});

test('npm needs a terminal approval before a batch can read protected settings', () => {
  const challenge = {
    status: 1,
    stdout: JSON.stringify({ error: { code: 'EOTP' } }),
  };
  let approvals = 0;
  const approve = () => {
    approvals++;
  };
  expect(
    readPublishers(
      client,
      () => (approvals ? { status: 0, stdout: both } : challenge),
      approve,
    ),
  ).toBe(both);
  expect(approvals).toBe(1);
  expect(() => readPublishers(client, () => challenge, approve)).toThrow(
    client,
  );
  expect(approvals).toBe(2);
});

test('a failed lookup never counts as an empty list or triggers an unrelated login', () => {
  const failure = { status: 1, stdout: '' };
  expect(() =>
    readPublishers(
      engine,
      () => failure,
      () => {
        throw new Error('unexpected challenge');
      },
    ),
  ).toThrow(engine);
});

test('a sparse checkout or extra package cannot pass an audit or receive partial grants', async () => {
  for (const names of [
    [client],
    [...PACKED_PACKAGE_NAMES, '@maelstrom-co/extra'],
    [...PACKED_PACKAGE_NAMES.slice(1), engine],
  ]) {
    for (const apply of [false, true]) {
      const calls: string[] = [];
      await expect(
        configurePreviewPublishers(names, apply, {
          list: (name) => {
            calls.push(name);
            return both;
          },
          add: (name) => calls.push(name),
        }),
      ).rejects.toThrow('package set');
      expect(calls).toEqual([]);
    }
  }
});
