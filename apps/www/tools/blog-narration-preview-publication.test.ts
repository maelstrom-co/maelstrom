import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { isPreviewComparisonCurrent } from '@maelstrom-co/scripts/preview-lifecycle';

import {
  fixtureSpeech,
  memoryStore,
  mockSecret,
} from '../e2e/fixtures/blog/narration';
import { previewNarrationBase } from '../src/lib/blog-narration-preview';
import { publishPreviewNarration } from './blog-narration-preview-publication';
import {
  publishNarration,
  publishNarrationArticle,
  type NarrationPublication,
} from './blog-narration-publication';

const base = previewNarrationBase(
  'https://delivery.example',
  '42',
  'a'.repeat(40),
);
const prefix = base.pathname.slice(1);
const slug = 'fixture-post';
const path = `/blog/${slug}/`;
const manifestPath = `${path.slice(1)}narration.json`;

const archive = (links: string[] = [path]) => `
  <main class="blog-archive" data-narration-preview-base="${base.href}">
    <a href="https://external.example/">Other links are ignored</a>
    <ul class="blog-list">${links
      .map(
        (link) => `
      <li><article class="blog-card"><h2><a href="${link}">Article</a></h2></article></li>
    `,
      )
      .join('')}</ul>
  </main>`;

const article = (
  content: string,
  resourceRoot = 'https://external.example',
  pathname = path,
) => `<!doctype html>
  <head><title>Unserved metadata</title><link rel="stylesheet" href="${resourceRoot}/style"></head>
  <main class="blog-page"><article>
    <header><h1 data-narration-text>Story title</h1><p data-narration-text>Short description.</p></header>
    <section data-narration-assets="${base.href}" data-narration-player="${base.href}${pathname.slice(1)}narration.json"></section>
    <div class="blog-prose" data-narration-text>
      <p>${content}</p>
      <script src="${resourceRoot}/script"></script>
      <script>fetch('${resourceRoot}/executed')</script>
      <script type="application/json" id="narration-input">{"text":"An injected alternate transcript", "voiceId":"other"}</script>
      <img src="${resourceRoot}/image" alt="Decorative">
      <iframe src="${resourceRoot}/frame"></iframe>
      <pre>Skipped example</pre>
    </div>
  </article></main>`;

function html(content: string) {
  return new Response(content, {
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
}

import {
  baselineCandidatePaths,
  buildNarrationBaseline,
  compareNarrationBaseline,
} from './preview-narration-baseline';

const settings = { apiKey: mockSecret, voiceId: 'myvoice', voiceRevision: '1' };

test('trusted preview fetches served HTML, stages speech before its manifest, and production reuses identical bytes', async () => {
  const output = await mkdtemp(join(tmpdir(), 'narration-preview-'));
  const requested: string[] = [];
  const spoken: string[] = [];
  const delivered = new Map<
    string,
    { asset: string | Uint8Array; type: string }
  >();
  const objects = new Map<string, string>();
  const titleContent =
    'A <a href="https://external.example/unread-path">spoken label</a> repeats repeats.';
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request, server) {
      expect(request.headers.has('authorization')).toBe(false);
      expect(request.headers.has('cookie')).toBe(false);
      const { pathname } = new URL(request.url);
      requested.push(pathname);
      if (pathname === '/blog/') return html(archive());
      if (pathname === path)
        return html(article(titleContent, server.url.origin));
      return new Response('Subresource should never load', { status: 404 });
    },
  });
  let failManifest = true;
  const publication: NarrationPublication = {
    ...settings,
    store: memoryStore(objects),
    limit: 24,
    async request(url, init) {
      spoken.push(JSON.parse(String(init.body)).text);
      return fixtureSpeech(url, init);
    },
  };
  const options = {
    maySynthesize: () => true,
    readTarget: async () => server.url.href,
    deliveryBase: base,
    publication,
    async deliver(key: string, asset: string | Uint8Array, type: string) {
      if (key.endsWith('narration.json') && failManifest)
        throw new Error('Interrupted delivery');
      delivered.set(key, { asset, type });
    },
  };

  try {
    await expect(publishPreviewNarration(options)).rejects.toThrow(
      'Interrupted delivery',
    );
    const earlier = spoken.join('');
    expect(earlier).toBe(
      'Story title Short description. A spoken label repeats repeats.',
    );
    expect(requested).toEqual(['/blog/', path]);
    expect(delivered.size).toBeGreaterThan(1);
    expect(
      [...delivered.values()].every(({ type }) => type === 'audio/wav'),
    ).toBe(true);
    expect(delivered.has(prefix + manifestPath)).toBe(false);

    failManifest = false;
    const calls = spoken.length;
    expect(await publishPreviewNarration(options)).toMatchObject({
      status: 'published',
      published: 1,
    });
    expect(spoken).toHaveLength(calls);
    const manifest = delivered.get(prefix + manifestPath);
    expect(manifest?.type).toBe('application/json');
    const post = join(output, path);
    await mkdir(post, { recursive: true });
    await writeFile(join(post, 'index.html'), article(titleContent));
    await publishNarration(output, publication);
    expect(spoken).toHaveLength(calls);

    for (const [key, { asset }] of delivered) {
      const local = await readFile(join(output, key.slice(prefix.length)));
      expect(local).toEqual(Buffer.from(asset));
    }
    await publishNarration(output, { ...publication, voiceRevision: '2' });
    expect(spoken.length).toBeGreaterThan(calls);
    const voiceCalls = spoken.length;
    await writeFile(join(post, 'index.html'), article('Edited prose'));
    await publishNarration(output, publication);
    expect(spoken.length).toBeGreaterThan(voiceCalls);
    const committed = JSON.parse(String(manifest?.asset)) as {
      version: string;
    };
    const key = `blog-narration/${committed.version}/0.json`;
    const chunk = JSON.parse(objects.get(key) ?? '{}');
    chunk.timing.sha256 = '0'.repeat(64);
    objects.set(key, JSON.stringify(chunk));
    const beforeCorruptRetry = spoken.length;
    await expect(publishPreviewNarration(options)).rejects.toThrow(
      'Invalid cached narration chunk',
    );
    expect(spoken).toHaveLength(beforeCorruptRetry);
    expect(delivered.get(prefix + manifestPath)).toEqual(manifest);
  } finally {
    server.stop(true);
    await rm(output, { recursive: true, force: true });
  }
});

test('archive redirects, unsafe links and oversized public responses authorize no paid requests', async () => {
  const visited: string[] = [];
  let providerCalls = 0;
  let archiveResponse = () =>
    new Response(null, { status: 302, headers: { location: '/never' } });
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const { pathname } = new URL(request.url);
      visited.push(pathname);
      return pathname === '/blog/'
        ? archiveResponse()
        : html(article('Never spoken'));
    },
  });
  const options = {
    maySynthesize: () => true,
    readTarget: async () => server.url.href,
    deliveryBase: base,
    async deliver() {
      throw new Error('No assets expected');
    },
    publication: {
      ...settings,
      store: memoryStore(),
      async request() {
        providerCalls++;
        throw new Error('No synthesis expected');
      },
    },
  };
  try {
    await expect(publishPreviewNarration(options)).rejects.toThrow();
    archiveResponse = () =>
      html(archive(['https://external.example/blog/post/']));
    expect(await publishPreviewNarration(options)).toMatchObject({
      published: 0,
    });
    for (const unsafe of [
      'https://user:password@external.example/blog/post/',
      '/blog/post/?query=yes',
      '/blog/post/#fragment',
      '/blog/../post/',
      '/blog/hide%2Fseparator/',
      '/blog/hide%5Cseparator/',
      '/blog/post/&#10;',
    ]) {
      archiveResponse = () => html(archive([unsafe]));
      await expect(publishPreviewNarration(options)).rejects.toThrow(
        'Invalid or duplicate',
      );
    }
    archiveResponse = () => html(' '.repeat(2 * 1024 * 1024 + 1));
    await expect(publishPreviewNarration(options)).rejects.toThrow(
      'byte limit',
    );
    expect(visited).toEqual(Array<string>(10).fill('/blog/'));
    expect(providerCalls).toBe(0);
  } finally {
    server.stop(true);
  }
});

test('queued or replaced preview heads cannot spend or publish a reader manifest', async () => {
  const target = 'https://preview.example/';
  let pages = 0;
  let providerCalls = 0;
  const delivered: string[] = [];
  const publication = {
    ...settings,
    store: memoryStore(),
    async request(url: string, init: RequestInit) {
      providerCalls++;
      return fixtureSpeech(url, init);
    },
  };
  const options = {
    maySynthesize: () => true,
    deliveryBase: base,
    publication,
    async requestPage(url: URL) {
      pages++;
      return url.pathname === '/blog/'
        ? html(archive())
        : html(article('Shown text'));
    },
    async deliver(key: string) {
      delivered.push(key);
    },
  };
  expect(
    await publishPreviewNarration({
      ...options,
      readTarget: async () => undefined,
    }),
  ).toEqual({ status: 'stale' });
  expect(pages).toBe(0);

  let checks = 0;
  const run = (maximumChecks: number) =>
    publishPreviewNarration({
      ...options,
      publication: { ...publication, store: memoryStore() },
      readTarget: async () => (++checks <= maximumChecks ? target : undefined),
    });
  await expect(run(1)).rejects.toThrow('no longer current');
  expect(providerCalls).toBe(0);
  expect(delivered).toEqual([]);

  checks = 0;
  await expect(run(2)).rejects.toThrow('no longer current');
  expect(providerCalls).toBe(0);
  expect(delivered).toEqual([]);

  checks = 0;
  await expect(run(3)).rejects.toThrow('no longer current');
  expect(providerCalls).toBe(0);
  expect(delivered).toEqual([]);

  checks = 0;
  await expect(run(4)).rejects.toThrow('no longer current');
  expect(providerCalls).toBe(1);
  expect(delivered).toHaveLength(1);
  expect(delivered[0]).toEndWith('.wav');
});

for (const stage of ['comparison', 'configured hook'] as const) {
  test(`preview rechecks the approved target after the ${stage}`, async () => {
    let target: string | undefined = 'https://preview.example/';
    let comparisonChecks = 0;
    const sent: string[] = [];
    await expect(
      publishPreviewNarration({
        deliveryBase: base,
        readTarget: async () => target,
        maySynthesize: () => true,
        async isSynthesisCurrent() {
          if (++comparisonChecks === 2 && stage === 'comparison')
            target = undefined;
          return true;
        },
        async requestPage(url) {
          return url.pathname === '/blog/'
            ? html(archive())
            : html(article('Shown text'));
        },
        async deliver() {
          throw new Error('Stale preview must not deliver audio');
        },
        publication: {
          ...settings,
          store: memoryStore(),
          async beforeSend(characters) {
            expect(characters).toBe(
              'Story title Short description. Shown text'.length,
            );
            if (stage === 'configured hook') target = undefined;
          },
          async request(url, init) {
            sent.push(url);
            return fixtureSpeech(url, init);
          },
        },
      }),
    ).rejects.toThrow('no longer current');
    expect(sent).toEqual([]);
  });
}

test('a preview send hook cannot leave a stale comparison authorized', async () => {
  let comparisonCurrent = true;
  let paid = 0;
  expect(
    await publishPreviewNarration({
      deliveryBase: base,
      readTarget: async () => 'https://preview.example/',
      maySynthesize: () => true,
      isSynthesisCurrent: async () => comparisonCurrent,
      requestPage: async (url) =>
        url.pathname === '/blog/'
          ? html(archive())
          : html(article('Shown text')),
      async deliver() {},
      publication: {
        ...settings,
        store: memoryStore(),
        async beforeSend() {
          comparisonCurrent = false;
        },
        async request(url, init) {
          paid++;
          return fixtureSpeech(url, init);
        },
      },
    }),
  ).toMatchObject({ published: 0, skipped: { cacheOnly: 1 } });
  expect(paid).toBe(0);
});

test('the configured preview send hook can stop paid dispatch after a claim', async () => {
  let paid = 0;
  let time = 0;
  let allow = false;
  const checked: number[] = [];
  const options = {
    deliveryBase: base,
    readTarget: async () => 'https://preview.example/',
    maySynthesize: () => true,
    requestPage: async (url: URL) =>
      url.pathname === '/blog/' ? html(archive()) : html(article('Shown text')),
    async deliver() {},
    publication: {
      ...settings,
      store: memoryStore(),
      now: () => time,
      async beforeSend(characters: number) {
        await Promise.resolve();
        checked.push(characters);
        if (!allow) throw new Error('Dispatch paused');
      },
      async request(url: string, init: RequestInit) {
        paid++;
        return fixtureSpeech(url, init);
      },
    },
  };
  await expect(publishPreviewNarration(options)).rejects.toThrow(
    'Dispatch paused',
  );
  expect(paid).toBe(0);
  allow = true;
  time += 60_000;
  expect(await publishPreviewNarration(options)).toMatchObject({
    published: 1,
  });
  expect(checked).toEqual([41, 41]);
  expect(paid).toBe(1);
});

test('preview rejects extra narration marks and bounds text and total paid characters', async () => {
  let served = article('Some text').replace(
    '<main ',
    '<h1 data-narration-text>Unapproved extra</h1><main ',
  );
  let paid = 0;
  const second = '/blog/second/';
  const cached = '/blog/cached/';
  const manifests: string[] = [];
  let paths = [path];
  const options = {
    maySynthesize: () => true,
    deliveryBase: base,
    readTarget: async () => 'https://preview.example/',
    async requestPage(url: URL) {
      if (url.pathname === '/blog/') return html(archive(paths));
      if (url.pathname === second)
        return html(article('next '.repeat(3_000), undefined, second));
      if (url.pathname === cached)
        return html(article('Cached story', undefined, cached));
      return html(served);
    },
    async deliver(key: string) {
      if (key.endsWith('narration.json')) manifests.push(key);
    },
    publication: {
      ...settings,
      store: memoryStore(),
      async request(_url: string, init: RequestInit) {
        const characters = [...(JSON.parse(String(init.body)).text as string)];
        paid += characters.length;
        return Response.json({
          audio_base64: Buffer.alloc((characters.length + 1) * 2).toString(
            'base64',
          ),
          alignment: {
            characters,
            character_start_times_seconds: characters.map(
              (_, index) => index / 16_000,
            ),
            character_end_times_seconds: characters.map(
              (_, index) => (index + 1) / 16_000,
            ),
          },
        });
      },
    },
  };
  await expect(publishPreviewNarration(options)).rejects.toThrow(
    'Missing eligible',
  );
  served = article('speak '.repeat(4_100));
  expect(await publishPreviewNarration(options)).toMatchObject({
    published: 0,
    skipped: { transcript: 1 },
  });
  expect(paid).toBe(0);
  paths = [cached];
  expect(await publishPreviewNarration(options)).toMatchObject({
    published: 1,
  });

  paid = 0;
  manifests.length = 0;
  served = article('speak '.repeat(3_000));
  paths = [path, second, cached];
  expect(await publishPreviewNarration(options)).toMatchObject({
    published: 2,
    skipped: { budget: 1 },
  });
  expect(paid).toBe('Story title Short description. '.length + 18_000 - 1);
  expect(manifests).toEqual([
    prefix + manifestPath,
    `${prefix}${cached.slice(1)}narration.json`,
  ]);
});

test('a new post is narrated even when older posts fill the archive and transcript budget', async () => {
  const paths = [
    path,
    ...Array.from({ length: 50 }, (_, index) => `/blog/older-${index}/`),
  ];
  const edited = paths[50];
  const visited: string[] = [];
  const manifests: string[] = [];
  const result = await publishPreviewNarration({
    deliveryBase: base,
    readTarget: async () => 'https://preview.example/',
    maySynthesize: () => true,
    readPriorityPaths: async () => [
      edited,
      'https://external.example/blog/other/',
    ],
    async requestPage(url) {
      visited.push(url.pathname);
      if (url.pathname === '/blog/') return html(archive(paths));
      return html(
        article(
          url.pathname === path || url.pathname === edited
            ? 'New story'
            : 'old '.repeat(10_000),
          undefined,
          url.pathname,
        ),
      );
    },
    async deliver(key) {
      if (key.endsWith('narration.json')) manifests.push(key);
    },
    publication: { ...settings, store: memoryStore(), request: fixtureSpeech },
  });
  expect(visited).toEqual(['/blog/', edited, ...paths.slice(0, 39)]);
  expect(result).toMatchObject({
    published: 2,
    skipped: { older: 11, transcript: 38 },
  });
  expect(manifests).toEqual([
    `${prefix}${edited.slice(1)}narration.json`,
    prefix + manifestPath,
  ]);
});

test('older responses cannot discard a priority article when downloads hit their limits', async () => {
  const older = Array.from(
    { length: 7 },
    (_, index) => `/blog/older-${index}/`,
  );
  const visited: string[] = [];
  const manifests: string[] = [];
  let individualOnly = true;
  const publish = () =>
    publishPreviewNarration({
      deliveryBase: base,
      readTarget: async () => 'https://preview.example/',
      maySynthesize: () => true,
      readPriorityPaths: async () => [path],
      async requestPage(url) {
        visited.push(url.pathname);
        if (url.pathname === '/blog/') return html(archive([...older, path]));
        const large =
          url.pathname !== path &&
          (!individualOnly || url.pathname === older[0]);
        const padding = large ? (individualOnly ? 2_100_000 : 1_900_000) : 0;
        return html(
          article('Priority story', undefined, url.pathname) +
            `<!--${' '.repeat(padding)}-->`,
        );
      },
      async deliver(key) {
        if (key.endsWith('narration.json')) manifests.push(key);
      },
      publication: {
        ...settings,
        store: memoryStore(),
        request: fixtureSpeech,
      },
    });

  expect(await publish()).toMatchObject({
    published: 7,
    skipped: { download: 1 },
  });
  expect(visited).toEqual(['/blog/', path, ...older]);
  expect(manifests).toEqual([
    prefix + manifestPath,
    ...older
      .slice(1)
      .map((route) => `${prefix}${route.slice(1)}narration.json`),
  ]);

  individualOnly = false;
  visited.length = 0;
  manifests.length = 0;
  expect(await publish()).toMatchObject({
    published: 6,
    skipped: { download: 2 },
  });
  expect(visited).toEqual(['/blog/', path, ...older.slice(0, 6)]);
  expect(manifests).toEqual([
    prefix + manifestPath,
    ...older
      .slice(0, 5)
      .map((route) => `${prefix}${route.slice(1)}narration.json`),
  ]);
});

test('only added or changed speech from a complete legacy baseline consumes the cold-cache budget', async () => {
  const output = await mkdtemp(join(tmpdir(), 'narration-baseline-'));
  const alpha = '/blog/modified/';
  const old = '/blog/old-name/';
  const renamed = '/blog/new-name/';
  const deleted = '/blog/deleted/';
  const fresh = '/blog/added/';
  const relocated = '/blog/relocated/';
  const oversized = '/blog/unrelated-long/';
  const missingUnrelated = '/blog/missing-unrelated/';
  const missing = '/blog/missing/';
  const untouched = '/blog/untouched/';
  const changed = '/blog/changed/';
  const identity = {
    run: '100',
    attempt: '1',
    job: 'render-blog-narration-baseline',
    repository: 'example/project',
    pull: '42',
    head: 'a'.repeat(40),
    mergeBase: 'b'.repeat(40),
  };
  const changes = [
    { path: alpha, previousPath: alpha },
    { path: changed, previousPath: changed },
    { path: renamed, previousPath: old },
    { path: fresh, previousPath: null },
    { path: relocated, previousPath: null },
    { path: missing, previousPath: missing },
  ];
  const write = async (path: string, markup: string) => {
    const slug = join(output, path);
    await mkdir(slug, { recursive: true });
    await writeFile(join(slug, 'index.html'), markup);
  };
  const removedPaths = [deleted];
  const candidates = baselineCandidatePaths({ posts: changes, removedPaths });
  expect(candidates).toEqual([alpha, changed, old, missing, deleted]);
  const comparePaths = [
    alpha,
    changed,
    old,
    deleted,
    untouched,
    oversized,
    missingUnrelated,
  ];
  const legacy = (body: string) =>
    article(body)
      .replaceAll(' data-narration-text', '')
      .replace(
        '<section data-narration-assets',
        '<section hidden data-narration-assets',
      )
      .replace(
        '</header>',
        '<p><time>2000-01-01</time> By Owner</p><ul class="blog-labels"><li>Old label</li></ul></header>',
      );
  const headPaths = [
    alpha,
    changed,
    renamed,
    fresh,
    relocated,
    missing,
    untouched,
  ];
  const served = new Map([
    [
      alpha,
      'Same visible <strong>words</strong></p><p>inside a <a href="/new-link">link</a>.',
    ],
    [changed, 'New words for edited article.'],
    [renamed, 'Same spoken words for renamed article.'],
    [fresh, 'Newly added article.'],
    [relocated, 'Deleted <strong>article</strong>.'],
    [missing, 'No known base article.'],
    [untouched, 'Existing archive article.'],
  ]);
  const spoken: string[] = [];
  const publication: NarrationPublication = {
    ...settings,
    store: memoryStore(),
    async request(url, init) {
      spoken.push(JSON.parse(String(init.body)).text);
      return fixtureSpeech(url, init);
    },
  };
  const options = {
    deliveryBase: base,
    readTarget: async () => 'https://preview.example/',
    requestPage: async (url: URL) =>
      url.pathname === '/blog/'
        ? html(archive(headPaths))
        : html(
            article(served.get(url.pathname) ?? '', undefined, url.pathname),
          ),
    deliver: async () => {},
    publication,
  };
  try {
    await write('/blog/', archive(comparePaths));
    await write(
      alpha,
      legacy(
        'Same visible <em>words</em> inside a <a href="/old-link">link</a>.',
      ),
    );
    await write(changed, legacy('Previous words for edited article.'));
    await write(old, legacy('Same spoken words for renamed article.'));
    await write(deleted, legacy('Deleted article.'));
    await write(untouched, legacy('Existing archive article.'));
    await write(
      oversized,
      legacy('An oversized unrelated article. '.repeat(2_000)),
    );
    const inventory = await buildNarrationBaseline(
      output,
      identity,
      candidates,
    );
    const eligibleOnPublisherRetry = compareNarrationBaseline(
      inventory,
      { ...identity, attempt: '2' },
      changes,
      removedPaths,
    );
    const stale = compareNarrationBaseline(
      inventory,
      { ...identity, run: '999', attempt: '2' },
      changes,
      removedPaths,
    );
    expect(
      await publishPreviewNarration({ ...options, maySynthesize: stale }),
    ).toMatchObject({
      published: 0,
      skipped: { cacheOnly: 7 },
    });
    expect(spoken).toHaveLength(0);
    expect(
      await publishPreviewNarration({
        ...options,
        maySynthesize: eligibleOnPublisherRetry,
      }),
    ).toMatchObject({
      published: 2,
      skipped: { cacheOnly: 5 },
    });
    expect(spoken).toEqual([
      'Story title Short description. New words for edited article.',
      'Story title Short description. Newly added article.',
    ]);
    expect(await publishPreviewNarration(options)).toMatchObject({
      published: 2,
      skipped: { cacheOnly: 5 },
    });
    expect(spoken).toHaveLength(2);

    const warmStore = memoryStore();
    const warmPublication = { ...publication, store: warmStore };
    await publishNarrationArticle(
      'Story title Short description. Same visible words inside a link.',
      warmPublication,
      { async writeAudio() {}, async writeManifest() {} },
    );
    const afterWarmSeed = spoken.length;
    expect(
      await publishPreviewNarration({
        ...options,
        publication: warmPublication,
        maySynthesize: eligibleOnPublisherRetry,
        // Permit only the already-generated formatting case in this warm-cache read.
        readPriorityPaths: async () => [alpha],
        requestPage: async (url: URL) =>
          url.pathname === '/blog/'
            ? html(archive([alpha]))
            : html(article(served.get(alpha) ?? '', undefined, alpha)),
      }),
    ).toMatchObject({ published: 1 });
    expect(spoken).toHaveLength(afterWarmSeed);
    spoken.pop();

    await write(old, legacy('Previous spoken words for renamed article.'));
    const editedRename = compareNarrationBaseline(
      await buildNarrationBaseline(output, identity, candidates),
      identity,
      changes,
      removedPaths,
    );
    expect(
      await publishPreviewNarration({
        ...options,
        maySynthesize: editedRename,
      }),
    ).toMatchObject({
      published: 3,
      skipped: { cacheOnly: 4 },
    });
    expect(spoken).toHaveLength(3);
    expect(spoken[2]).toEndWith('Same spoken words for renamed article.');

    await write(
      '/blog/',
      archive(comparePaths.filter((path) => path !== deleted)),
    );
    await expect(
      buildNarrationBaseline(output, identity, candidates),
    ).rejects.toThrow('Incomplete baseline archive');
    await write('/blog/', archive(comparePaths));
    await write(old, '<main>Unknown template</main>');
    await write(deleted, '<main>Unknown template</main>');
    const unknown = compareNarrationBaseline(
      await buildNarrationBaseline(output, identity, candidates),
      identity,
      changes,
      removedPaths,
    );
    expect(
      await publishPreviewNarration({
        ...options,
        publication: { ...publication, store: memoryStore() },
        maySynthesize: unknown,
      }),
    ).toMatchObject({ published: 1, skipped: { cacheOnly: 6 } });
    expect(spoken).toHaveLength(4);
    expect(spoken[3]).toEndWith('New words for edited article.');
  } finally {
    await rm(output, { recursive: true, force: true });
  }
});

for (const [failedRead, reason, timing] of [
  [1, 'retargeted', 'before claim'],
  [1, 'unavailable', 'before claim'],
  [2, 'retargeted', 'after claim'],
  [2, 'unavailable', 'after claim'],
  [3, 'retargeted', 'between chunks'],
] as const) {
  test(`a ${reason} baseline ${timing} still allows cached articles`, async () => {
    const context = {
      repository: 'example/project',
      prNumber: '42',
      approvedSha: 'a'.repeat(40),
    };
    const baseTip = {
      repository: context.repository,
      ref: 'main',
      sha: 'b'.repeat(40),
    };
    const cached = '/blog/cached/';
    const now = 40_000;
    const betweenChunks = timing === 'between chunks';
    const objects = new Map<string, string>();
    const store = memoryStore(objects);
    const publication = {
      ...settings,
      store,
      now: () => now,
      limit: 60,
      request: fixtureSpeech,
    };
    await publishNarrationArticle(
      'Story title Short description. The cached article.',
      publication,
      { async writeAudio() {}, async writeManifest() {} },
    );
    const existingKeys = new Set(objects.keys());
    let comparisonReads = 0;
    let providerCalls = 0;
    const manifests: string[] = [];
    const github = {
      githubToken: 'mock',
      fetch: (async () => {
        const failed = ++comparisonReads >= failedRead;
        if (failed && reason === 'unavailable') {
          throw new Error('GitHub comparison read timed out');
        }
        return Response.json({
          state: 'open',
          head: {
            sha: context.approvedSha,
            ref: 'topic',
            repo: { full_name: context.repository },
          },
          base: {
            sha: baseTip.sha,
            ref: failed ? 'release' : baseTip.ref,
            repo: { full_name: context.repository },
          },
          labels: [{ name: 'deploy-preview' }],
        });
      }) as typeof fetch,
    };
    const diagnostics: string[] = [];
    const outcome = await publishPreviewNarration({
      report: (message) => diagnostics.push(message),
      deliveryBase: base,
      readTarget: async () => 'https://preview.example/',
      maySynthesize: (route) => route === path,
      async isSynthesisCurrent() {
        return isPreviewComparisonCurrent(context, baseTip, github);
      },
      requestPage: async (url) =>
        url.pathname === '/blog/'
          ? html(archive([path, cached]))
          : html(
              article(
                url.pathname === cached
                  ? 'The cached article.'
                  : betweenChunks
                    ? 'The new article has more than one chunk. '.repeat(5)
                    : 'The new article.',
                undefined,
                url.pathname,
              ),
            ),
      async deliver(key) {
        if (key.endsWith('narration.json')) manifests.push(key);
      },
      publication: {
        ...publication,
        async request(url, init) {
          providerCalls++;
          return fixtureSpeech(url, init);
        },
      },
    });
    expect(outcome).toMatchObject({
      published: 1,
      skipped: { cacheOnly: 1, held: 0 },
    });
    expect(providerCalls).toBe(betweenChunks ? 1 : 0);
    expect(comparisonReads).toBe(failedRead);
    expect(manifests).toEqual([`${prefix}${cached.slice(1)}narration.json`]);
    const newObjects = [...objects].filter(([key]) => !existingKeys.has(key));
    expect(diagnostics).toEqual([
      `${reason === 'retargeted' ? 'PR comparison changed' : 'GitHub comparison could not be verified'} for ${path} (${timing === 'after claim' ? 'before send' : 'before claim'})`,
    ]);
    const attemptObjects = newObjects.filter(([key]) =>
      key.startsWith('blog-narration-attempts/'),
    );
    if (timing === 'after claim') {
      expect(attemptObjects).toHaveLength(1);
      const [key, claim] = attemptObjects[0];
      expect(key).toMatch(/^blog-narration-attempts\/.+\/0\.json$/u);
      expect(JSON.parse(claim)).toMatchObject({ retryAt: now + 60_000 });
      expect(
        newObjects.some(([key]) => key.startsWith('blog-narration/')),
      ).toBe(false);
    } else if (betweenChunks) {
      expect(
        attemptObjects.filter(([key]) => key.endsWith('.response')),
      ).toHaveLength(1);
      expect(
        attemptObjects.filter(([key]) => key.endsWith('.json')),
      ).toHaveLength(1);
    } else {
      expect(newObjects).toEqual([]);
    }
  });
}

for (const situation of ['long route', 'shortened transcript'] as const) {
  test(`baseline can verify new speech beside a ${situation}`, async () => {
    const output = await mkdtemp(join(tmpdir(), 'narration-baseline-'));
    const other = `/blog/${'a'.repeat(194)}/`;
    const oldBody =
      situation === 'shortened transcript'
        ? 'x'.repeat(20_001 - 'Story title Short description. '.length)
        : 'Original prose.';
    const body =
      situation === 'shortened transcript'
        ? 'y'.repeat(1_000 - 'Story title Short description. '.length)
        : 'Replacement prose.';
    const routes = situation === 'long route' ? [path, other] : [path];
    const identity = {
      run: '100',
      attempt: '1',
      job: 'render-blog-narration-baseline',
      repository: 'example/project',
      pull: '42',
      head: 'a'.repeat(40),
      mergeBase: 'b'.repeat(40),
    };
    const changes = [{ path, previousPath: path }];
    const paid: string[] = [];
    try {
      await mkdir(join(output, path), { recursive: true });
      await writeFile(join(output, 'blog/index.html'), archive(routes));
      await writeFile(join(output, path, 'index.html'), article(oldBody));
      if (situation === 'long route') {
        await mkdir(join(output, other), { recursive: true });
        await writeFile(
          join(output, other, 'index.html'),
          article('Unchanged prose.', undefined, other),
        );
      }
      const inventory = await buildNarrationBaseline(output, identity, [path]);
      const outcome = await publishPreviewNarration({
        deliveryBase: base,
        readTarget: async () => 'https://preview.example/',
        maySynthesize: compareNarrationBaseline(
          inventory,
          identity,
          changes,
          [],
        ),
        requestPage: async (url) =>
          url.pathname === '/blog/'
            ? html(archive(routes))
            : html(
                article(
                  url.pathname === path ? body : 'Unchanged prose.',
                  undefined,
                  url.pathname,
                ),
              ),
        async deliver() {},
        publication: {
          ...settings,
          store: memoryStore(),
          async request(url, init) {
            paid.push(JSON.parse(String(init.body)).text);
            return fixtureSpeech(url, init);
          },
        },
      });
      expect(outcome).toMatchObject({ status: 'published', published: 1 });
      expect(paid).toEqual([`Story title Short description. ${body}`]);
    } finally {
      await rm(output, { recursive: true, force: true });
    }
  });
}

const older = '/blog/older-post/';
for (const [failure, failedRoute] of [
  [408, older],
  [429, older],
  [503, older],
  [503, path],
  ['request timeout', older],
  ['response stream', older],
] as const) {
  test(`a preview download failure (${failure}) at ${failedRoute} preserves publication of other articles`, async () => {
    const healthy = failedRoute === path ? older : path;
    const fetched: string[] = [];
    const delivered: string[] = [];
    const reports: string[] = [];
    let paid = 0;
    const result = await publishPreviewNarration({
      deliveryBase: base,
      readTarget: async () => 'https://preview.example/',
      readPriorityPaths: async () => [path],
      maySynthesize: (route) => route === healthy,
      report: (message) => reports.push(message),
      async requestPage(url) {
        fetched.push(url.pathname);
        if (url.pathname === '/blog/') return html(archive([older, path]));
        if (url.pathname === failedRoute) {
          if (failure === 'request timeout')
            throw new DOMException('PRIVATE REQUEST DETAILS', 'TimeoutError');
          if (failure === 'response stream')
            return new Response(
              new ReadableStream({
                start(controller) {
                  controller.error(new Error('PRIVATE STREAM DETAILS'));
                },
              }),
              { headers: { 'content-type': 'text/html' } },
            );
          return new Response('temporarily unavailable', { status: failure });
        }
        return html(
          article('This article can be narrated.', undefined, healthy),
        );
      },
      async deliver(key) {
        delivered.push(key);
      },
      publication: {
        ...settings,
        store: memoryStore(),
        async request(url, init) {
          paid++;
          return fixtureSpeech(url, init);
        },
      },
    });
    expect(result).toMatchObject({
      status: 'published',
      published: 1,
      skipped: { download: 1 },
    });
    expect(fetched).toEqual(['/blog/', path, older]);
    expect(paid).toBe(1);
    expect(delivered.filter((key) => key.endsWith('/narration.json'))).toEqual([
      `${prefix}${healthy.slice(1)}narration.json`,
    ]);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toContain(failedRoute);
    expect(reports[0]).toContain(String(failure));
    expect(reports[0]).not.toContain('PRIVATE');
  });
}

test('a redirect or invalid article still blocks the preview batch after a priority article is validated', async () => {
  const older = '/blog/older-post/';
  const visited: string[] = [];
  let paid = 0;
  let failure = 'redirect';
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const { pathname } = new URL(request.url);
      visited.push(pathname);
      if (pathname === '/blog/') return html(archive([older, path]));
      if (pathname === path) return html(article('Priority article'));
      if (failure === 'redirect')
        return new Response(null, {
          status: 302,
          headers: { location: '/never/' },
        });
      return new Response(new Uint8Array([0xff]), {
        headers: { 'content-type': 'text/html' },
      });
    },
  });
  try {
    const publish = () =>
      publishPreviewNarration({
        deliveryBase: base,
        readTarget: async () => server.url.href,
        readPriorityPaths: async () => [path],
        maySynthesize: () => true,
        async deliver() {
          throw new Error('No delivery expected');
        },
        publication: {
          ...settings,
          store: memoryStore(),
          async request() {
            paid++;
            throw new Error('No synthesis expected');
          },
        },
      });
    await expect(publish()).rejects.toThrow();
    failure = 'invalid UTF-8';
    await expect(publish()).rejects.toThrow();
    expect(visited).toEqual(['/blog/', path, older, '/blog/', path, older]);
    expect(paid).toBe(0);
  } finally {
    server.stop(true);
  }
});

for (const unknown of [false, true]) {
  test(`preview spend budget ${unknown ? 'retains an unknown dispatch debit' : 'preserves characters on confirmed no-send'}`, async () => {
    const next = '/blog/next/';
    const first = 'first '.repeat(20).trim();
    const nextBody = 'word '.repeat(3_985).trim();
    const diagnostics: string[] = [];
    const paid: string[] = [];
    const secret = 'PRIVATE COMPARISON RESPONSE';
    let checks = 0;
    const result = await publishPreviewNarration({
      deliveryBase: base,
      readTarget: async () => 'https://preview.example/',
      report: (message) => diagnostics.push(message),
      maySynthesize: () => true,
      async isSynthesisCurrent() {
        if (++checks === 2 && !unknown) throw new Error(secret);
        return true;
      },
      async requestPage(url) {
        return url.pathname === '/blog/'
          ? html(archive([path, next]))
          : html(
              article(
                url.pathname === path ? first : nextBody,
                undefined,
                url.pathname,
              ),
            );
      },
      async deliver() {},
      publication: {
        ...settings,
        store: memoryStore(),
        async request(_url, init) {
          const { text } = JSON.parse(String(init.body)) as { text: string };
          paid.push(text);
          if (unknown && paid.length === 1)
            throw new Error('Provider response unknown');
          const characters = [...text];
          return Response.json({
            audio_base64: Buffer.alloc(characters.length * 4 + 4).toString(
              'base64',
            ),
            alignment: {
              characters,
              character_start_times_seconds: characters.map(
                (_, index) => index / 8000,
              ),
              character_end_times_seconds: characters.map(
                (_, index) => (index + 1) / 8000,
              ),
            },
          });
        },
      },
    });
    if (unknown) {
      expect(result).toMatchObject({
        published: 0,
        skipped: { held: 1, budget: 1 },
      });
      expect(paid[0]).toContain(first);
      expect(paid.join('').length).toBeLessThanOrEqual(20_000);
    } else {
      expect(result).toMatchObject({
        published: 1,
        skipped: { cacheOnly: 1, budget: 0 },
      });
      expect(paid.join('')).toBe(`Story title Short description. ${nextBody}`);
      expect(diagnostics).toEqual([
        `GitHub comparison could not be verified for ${path} (before send)`,
      ]);
      expect(diagnostics.join('')).not.toContain(secret);
    }
  });
}
