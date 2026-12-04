import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import {
  extractNarration,
  type NarrationManifest,
} from '../src/lib/blog-narration';
import { previewNarrationBase } from '../src/lib/blog-narration-preview';
import { publishPreviewNarration } from '../tools/blog-narration-preview-publication';
import { recoverProductionNarration } from '../tools/blog-narration-production-publication';
import {
  narrationVoiceHash,
  parseNarrationHtml,
  publishNarration,
} from '../tools/blog-narration-publication';
import {
  addExtraPost,
  outputText,
  sourcePosts,
  withBlogBuild,
} from './fixtures/blog/build';
import {
  fixtureSpeech,
  memoryStore,
  mockSecret,
} from './fixtures/blog/narration';

const posts = await sourcePosts();

for (const width of [1280, 375]) {
  for (const [index, post] of posts.entries()) {
    const {
      id: slug,
      data: { title: name, author: authorName, authorUrl },
    } = post;
    test(`${slug} card hit areas and keyboard links work at ${width}px`, async ({
      page,
    }) => {
      test.setTimeout(60_000);
      await page.setViewportSize({ width, height: 800 });
      for (const area of [
        '.blog-card-cover',
        '.blog-card-description',
        'padding',
      ]) {
        await page.goto('/blog/');
        const card = page.locator('.blog-list > li').nth(index);
        const target = area === 'padding' ? card : card.locator(area);
        await target.evaluate((element, padding) => {
          const box = element.getBoundingClientRect();
          window.scrollBy({
            top:
              box.y + (padding ? 8 : box.height / 2) - window.innerHeight / 2,
            behavior: 'instant',
          });
        }, area === 'padding');
        const box = await target.boundingBox();
        if (!box) throw new Error(`Missing card ${area}`);
        await page.mouse.click(
          box.x + (area === 'padding' ? 8 : box.width / 2),
          box.y + (area === 'padding' ? 8 : box.height / 2),
        );
        await page.waitForURL(`/blog/${slug}/`, {
          waitUntil: 'domcontentloaded',
        });
        await expect(page).toHaveURL(new RegExp(`/blog/${slug}/$`));
        await expect(
          page.getByRole('heading', { name, exact: false }),
        ).toBeVisible();
      }

      await page.goto('/blog/');
      const card = page.locator('.blog-list > li').nth(index);
      const title = card.getByRole('link', {
        name,
        exact: true,
      });
      const author = card.getByRole('link', { name: authorName, exact: true });
      await expect(card.getByRole('link')).toHaveCount(2);
      await expect(title).toHaveCSS('text-decoration-line', 'none');
      await title.hover();
      await expect(title).toHaveCSS('text-decoration-line', 'none');
      await expect(title).toHaveCSS('cursor', 'pointer');
      await title.focus();
      await page.keyboard.press('Tab');
      await expect(author).toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await expect(title).toBeFocused();
      await expect(title).toHaveCSS('text-decoration-line', 'none');
      await expect(card).toHaveCSS('outline-style', 'solid');
      await expect(card).toHaveCSS('outline-width', '2px');
      await page.keyboard.press('Enter');
      await page.waitForURL(`/blog/${slug}/`, {
        waitUntil: 'domcontentloaded',
      });
      await expect(page).toHaveURL(new RegExp(`/blog/${slug}/$`));
      await expect(
        page.getByRole('heading', { name, exact: true }),
      ).toBeVisible();
      await page.goto('/blog/');
      await expect(author).toHaveAttribute('href', authorUrl);
      await page.route(new URL(authorUrl).href, (route) =>
        route.fulfill({
          contentType: 'text/html',
          body: '<h1>Author site</h1>',
        }),
      );
      await author.click();
      await expect(page).toHaveURL(new URL(authorUrl).href);
    });
  }

  test(`main navigation opens the first blog post at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/');
    if (width === 375)
      await page.getByRole('button', { name: 'Open menu' }).click();
    await page
      .getByRole('navigation', { name: 'Main navigation' })
      .getByRole('link', { name: 'Blog', exact: true })
      .click();
    await expect(page).toHaveURL(/\/blog\/$/);
    await expect(
      page.getByRole('heading', { name: 'Blog', exact: true }),
    ).toBeVisible();
    const stories = page.locator('.blog-list > li');
    await expect(stories).toHaveCount(posts.length);
    await expect(stories.getByRole('heading', { level: 2 })).toHaveText(
      posts.map((post) => post.data.title),
    );
    for (const [index, post] of posts.entries()) {
      const cover = stories.nth(index).locator('img');
      await cover.scrollIntoViewIfNeeded();
      await expect(cover).toHaveAttribute('src', post.data.image);
      await expect(stories.nth(index).locator('h2 a')).toHaveAttribute(
        'href',
        `/blog/${post.id}/`,
      );
      await expect(cover).toHaveJSProperty('complete', true);
      expect(
        await cover.evaluate((image: HTMLImageElement) => image.naturalWidth),
      ).toBeGreaterThan(0);
    }
    const first = posts[0];
    if (!first) {
      await expect(
        page.getByText('No posts yet.', { exact: false }),
      ).toBeVisible();
      return;
    }
    const board = await page.locator('.blog-list').boundingBox();
    const feature = await stories.nth(0).boundingBox();
    const support =
      posts.length > 1 ? await stories.nth(1).boundingBox() : null;
    expect(board).not.toBeNull();
    if (!board || !feature) throw new Error('Missing bento cards');
    if (!support) {
      expect(feature.width).toBeCloseTo(board.width, 0);
    } else if (width === 1280) {
      expect(feature.width).toBeGreaterThan(support.width);
      expect(support.x).toBeGreaterThanOrEqual(feature.x + feature.width);
      expect(support.y).toBeCloseTo(feature.y, 0);
    } else {
      expect(feature.width).toBeCloseTo(board.width, 0);
      expect(support.width).toBeCloseTo(board.width, 0);
      expect(support.y).toBeGreaterThanOrEqual(feature.y + feature.height);
    }
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await page
      .getByRole('link', { name: first.data.title, exact: true })
      .click();
    await expect(page).toHaveURL(new RegExp(`/blog/${first.id}/$`));
    await expect(
      page.getByRole('heading', { name: first.data.title, exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole('link', { name: first.data.author, exact: true }),
    ).toHaveAttribute('href', first.data.authorUrl);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      'href',
      `https://maelstrom-ai.co/blog/${first.id}/`,
    );
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await page.getByRole('link', { name: '← All posts' }).click();
    await expect(page).toHaveURL(/\/blog\/$/);
  });
}

test('both index slash forms retain production canonical metadata; unknown posts return 404', async ({
  page,
}) => {
  for (const path of ['/blog', '/blog/']) {
    await page.goto(path);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      'href',
      'https://maelstrom-ai.co/blog/',
    );
    await expect(page.locator('meta[property="og:url"]')).toHaveAttribute(
      'content',
      'https://maelstrom-ai.co/blog/',
    );
  }
  for (const path of [
    '/blog/fixture-missing-post/',
    '/blog/pages/',
    '/blog/fixture-alpha/',
  ]) {
    expect((await page.goto(path))?.status()).toBe(404);
  }
});

test('isolated built MDX renders post links and production metadata on either slash form', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await withBlogBuild(async ({ output, build, inject }) => {
    await inject();
    build();
    // Fulfil built HTML at preview URLs, not a development-rendered substitute.
    const html = await outputText(output, 'blog/fixture-alpha/index.html');
    await page.route('https://preview.example/**', async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/blog/fixture-alpha' || path === '/blog/fixture-alpha/') {
        await route.fulfill({ contentType: 'text/html', body: html });
      } else if (path === '/blog/') {
        await route.fulfill({
          contentType: 'text/html',
          body: await outputText(output, 'blog/index.html'),
        });
      } else if (/^\/_astro\/[a-zA-Z0-9_.-]+$/.test(path)) {
        await route.fulfill({ path: join(output, path.slice(1)) });
      } else {
        await route.abort();
      }
    });
    for (const path of ['/blog/fixture-alpha', '/blog/fixture-alpha/']) {
      await page.setViewportSize({
        width: path.endsWith('/') ? 375 : 1280,
        height: 800,
      });
      await page.goto(`https://preview.example${path}`);
      await expect(
        page.getByRole('heading', { name: 'Fictional Alpha', exact: true }),
      ).toBeVisible();
      await expect(page.getByTestId('mdx-expression')).toHaveText('42');
      await expect(
        page.getByRole('link', { name: 'Example Author', exact: true }),
      ).toHaveAttribute('href', 'https://example.com/author');
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
        'href',
        'https://maelstrom-ai.co/blog/fixture-alpha/',
      );
      await expect(page.locator('meta[property="og:url"]')).toHaveAttribute(
        'content',
        'https://maelstrom-ai.co/blog/fixture-alpha/',
      );
      await expect(page.getByRole('list', { name: 'Labels' })).toHaveText(
        'engineeringMDX',
      );
      const labels = page.getByRole('list', { name: 'Labels' });
      await expect(labels).toHaveCSS('list-style-type', 'none');
      await expect(labels).toHaveCSS('display', 'flex');
      await expect(labels).toHaveCSS('padding-left', '0px');
      for (const [tag, marker, items] of [
        ['ul', 'disc', ['First unordered item', 'Second unordered item']],
        ['ol', 'decimal', ['First ordered item', 'Second ordered item']],
      ] as const) {
        const list = page.locator(`.blog-prose ${tag}`);
        await expect(list).toHaveCSS('list-style-type', marker);
        await expect(list.locator('li')).toHaveText([...items]);
        for (const item of await list.locator('li').all()) {
          await expect(item).toBeVisible();
          await expect(item).toHaveCSS('display', 'list-item');
          await expect(item).toHaveCSS('list-style-type', marker);
        }
      }
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true);
    }
    await page.getByRole('link', { name: '← All posts' }).click();
    await expect(page.locator('.blog-list')).toHaveCSS(
      'list-style-type',
      'none',
    );
    await expect(page.locator('.blog-list > li')).toHaveCount(3);
    await expect(page.getByRole('heading', { level: 2 })).toHaveText([
      'Fictional Alpha',
      'Fictional Zeta',
      'Fictional Old',
    ]);
    for (const width of [1280, 375]) {
      await page.setViewportSize({ width, height: 800 });
      const cards = page.locator('.blog-list > li');
      for (const card of await cards.all()) {
        await card.scrollIntoViewIfNeeded();
        expect(
          await card.evaluate((element) => {
            const box = element.getBoundingClientRect();
            const hit = document.elementFromPoint(box.x + 8, box.y + 8);
            const outside = document.elementFromPoint(box.x - 8, box.y + 8);
            return (
              hit === element.querySelector('h2 a') &&
              !element.contains(outside)
            );
          }),
        ).toBe(true);
      }
      const feature = await cards.nth(0).boundingBox();
      const support = await cards.nth(1).boundingBox();
      expect(feature).not.toBeNull();
      expect(support).not.toBeNull();
      if (feature && support) {
        if (width === 1280) {
          expect(feature.width).toBeGreaterThan(support.width);
          expect(support.x).toBeGreaterThanOrEqual(feature.x + feature.width);
        } else {
          expect(support.y).toBeGreaterThanOrEqual(feature.y + feature.height);
        }
      }
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true);
    }
  });
});

test('an extra source post adapts card count, order, routes, titles and image expectations', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await withBlogBuild(async ({ root, output, build }) => {
    await addExtraPost(root);
    const expected = await sourcePosts(root);
    expect(expected).toHaveLength(posts.length + 1);
    build();
    const files = new Map([['/blog/', 'blog/index.html']]);
    for (const post of expected) {
      files.set(`/blog/${post.id}/`, `blog/${post.id}/index.html`);
      if (post.data.image.startsWith('/'))
        files.set(post.data.image, post.data.image.slice(1));
    }
    await page.route('https://preview.example/**', async (route) => {
      const path = new URL(route.request().url()).pathname;
      const file = files.get(path);
      if (file) await route.fulfill({ path: join(output, file) });
      else if (/^\/_astro\/[a-zA-Z0-9_.-]+$/.test(path))
        await route.fulfill({ path: join(output, path.slice(1)) });
      else await route.abort();
    });
    await page.goto('https://preview.example/blog/');
    const cards = page.locator('.blog-list > li');
    await expect(cards).toHaveCount(expected.length);
    await expect(cards.locator('h2')).toHaveText(
      expected.map((post) => post.data.title),
    );
    for (const [index, post] of expected.entries()) {
      const card = cards.nth(index);
      await expect(card.locator('h2 a')).toHaveAttribute(
        'href',
        `/blog/${post.id}/`,
      );
      const image = card.locator('img');
      await image.scrollIntoViewIfNeeded();
      await expect(image).toHaveAttribute('src', post.data.image);
      await expect(image).toHaveJSProperty('complete', true);
      expect(
        await image.evaluate(
          (element: HTMLImageElement) => element.naturalWidth,
        ),
      ).toBeGreaterThan(0);
    }
    await expect(
      page.locator('img[src="/fixture-extra.svg"]'),
    ).toHaveJSProperty('naturalWidth', 40);
    for (const post of expected) {
      await page.goto(`https://preview.example/blog/${post.id}/`);
      await expect(page.locator('h1')).toHaveText(post.data.title);
      await expect(page.locator('meta[property="og:image"]')).toHaveAttribute(
        'content',
        new URL(post.data.image, 'https://maelstrom-ai.co').href,
      );
    }
  });
});

test('an initially empty glob watches additions, changes, deletion and recovery', async ({
  request,
  page,
}) => {
  test.setTimeout(180_000);
  await withBlogBuild(async ({ root, withDev }) => {
    const content = join(root, 'src/content/blog');
    await rm(content, { recursive: true });
    await mkdir(content);
    await writeFile(join(content, 'README.md'), 'Not a post');
    await withDev(async (origin) => {
      const index = async () => (await request.get(`${origin}/blog/`)).text();
      await expect.poll(index).toContain('No posts yet.');
      await addExtraPost(root);
      await expect
        .poll(index, { timeout: 30_000 })
        .toContain('Fictional extra publication');
      const path = join(content, 'fixture-extra.mdx');
      const source = await readFile(path, 'utf8');
      await writeFile(
        path,
        source.replace(
          'Fictional extra publication',
          'Fictional watched change',
        ),
      );
      await expect
        .poll(index, { timeout: 30_000 })
        .toContain('Fictional watched change');
      await rm(path);
      await expect.poll(index, { timeout: 30_000 }).toContain('No posts yet.');
      await writeFile(path, source);
      await expect
        .poll(index, { timeout: 30_000 })
        .toContain('Fictional extra publication');
      expect(
        (await request.get(`${origin}/blog/fixture-extra/`)).status(),
      ).toBe(200);
      for (const width of [1280, 375]) {
        await page.setViewportSize({ width, height: 800 });
        await page.goto(`${origin}/blog/`);
        const stories = page.locator('.blog-list > li');
        await expect(stories).toHaveCount(1);
        const board = await page.locator('.blog-list').boundingBox();
        const feature = await stories.first().boundingBox();
        if (!board || !feature) throw new Error('Missing singleton card');
        expect(feature.width).toBeCloseTo(board.width, 0);
        await stories.locator('h2 a').click();
        await expect(page).toHaveURL(`${origin}/blog/fixture-extra/`);
      }
    });
  });
});

test('published narration keeps one timeline, highlights the right repeated word, and preserves the article', async ({
  browser,
  page,
}) => {
  test.setTimeout(180_000);
  await withBlogBuild(async ({ output, build, inject }) => {
    await inject();
    build();
    const spoken: string[] = [];
    const manifestPath = 'blog/fixture-alpha/narration.json';
    const article = 'https://preview.example/blog/fixture-alpha/';
    await publishNarration(output, {
      apiKey: mockSecret,
      voiceId: 'myvoice',
      voiceRevision: '1',
      store: memoryStore(),
      limit: 24,
      async request(url, init) {
        spoken.push(JSON.parse(String(init.body)).text);
        return fixtureSpeech(url, init);
      },
    });
    const html = await outputText(output, 'blog/fixture-alpha/index.html');
    const manifestText = await outputText(output, manifestPath);
    const manifest: NarrationManifest = JSON.parse(manifestText);
    expect(html).not.toContain(mockSecret);
    expect(manifestText).not.toContain(mockSecret);

    let mediaRequests = 0;
    await page.route('https://preview.example/**', async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (
        path === '/blog/fixture-alpha/' ||
        path === '/blog/fixture-zeta/' ||
        path === '/blog/'
      ) {
        await route.fulfill({
          contentType: 'text/html',
          body: await outputText(output, `${path.slice(1)}index.html`),
        });
      } else if (path === `/${manifestPath}`) {
        await route.fulfill({
          contentType: 'application/json',
          body: manifestText,
        });
      } else if (/^\/_astro\/[a-zA-Z0-9_.-]+$/.test(path)) {
        const body = await readFile(join(output, path.slice(1)));
        expect(body.includes(mockSecret)).toBe(false);
        await route.fulfill({
          body,
          contentType: path.endsWith('.css')
            ? 'text/css'
            : 'application/javascript',
        });
      } else if (path.startsWith('/_blog-narration/')) {
        const body = await readFile(join(output, path.slice(1)));
        const start = Number(
          route
            .request()
            .headers()
            .range?.match(/bytes=(\d+)-/)?.[1] ?? 0,
        );
        mediaRequests++;
        expect(body.includes(mockSecret)).toBe(false);
        await route.fulfill({
          status: 206,
          headers: {
            'accept-ranges': 'bytes',
            'content-range': `bytes ${start}-${body.length - 1}/${body.length}`,
          },
          contentType: 'audio/wav',
          body: body.subarray(start),
        });
      } else {
        await route.fulfill({ status: 404 });
      }
    });
    await page.goto(article);
    const toggle = page.getByRole('button', { name: 'Play narration' });
    const seek = page.getByRole('slider', { name: 'Narration position' });
    await expect(toggle).toBeVisible();
    expect(mediaRequests).toBe(0);
    await toggle.focus();
    await page.keyboard.press('Space');
    await expect(
      page.getByRole('button', { name: 'Pause narration' }),
    ).toBeVisible();
    await expect
      .poll(() =>
        page
          .locator('audio')
          .evaluate((audio: HTMLAudioElement) => audio.currentTime),
      )
      .toBeGreaterThan(0);
    await page.getByRole('button', { name: 'Pause narration' }).click();
    await expect(page.locator('audio')).toHaveJSProperty('paused', true);

    const renderedSpeech = spoken.join('');
    const transcript = renderedSpeech.slice(
      renderedSpeech.indexOf('Fictional Alpha'),
    );
    expect(transcript).not.toContain('long line');
    expect(transcript).not.toContain('Invisible');
    let offset = 0;
    const echoes = manifest.chunks.flatMap((chunk) => {
      const times = chunk.words
        .filter((word) => transcript.slice(word.from, word.to) === 'Echo')
        .map((word) => ({
          time: offset + (word.start + word.end) / 2,
          offset,
        }));
      offset += chunk.duration;
      return times;
    });
    expect(echoes).toHaveLength(2);
    expect(echoes[1].offset).toBeGreaterThan(echoes[0].offset);

    const highlight = () =>
      page.evaluate(() => {
        const selected = CSS.highlights
          .get('narrated-word')
          ?.values()
          .next().value;
        if (!(selected instanceof Range)) return null;
        return {
          word: selected.toString(),
          linked:
            selected.startContainer.parentElement
              ?.closest('a')
              ?.getAttribute('href') ?? null,
        };
      });
    async function seekTo(time: number) {
      await seek.evaluate((slider: HTMLInputElement, time) => {
        slider.valueAsNumber = time;
        slider.dispatchEvent(new Event('input', { bubbles: true }));
      }, time);
    }
    await seekTo(echoes[1].time);
    await expect.poll(highlight).toEqual({ word: 'Echo', linked: '/blog/' });
    await seekTo(echoes[0].time);
    await expect.poll(highlight).toEqual({ word: 'Echo', linked: null });
    await seek.focus();
    await page.keyboard.press('Home');
    await expect.poll(highlight).toEqual({ word: 'Fictional', linked: null });
    await page.keyboard.press('End');
    await expect.poll(highlight).toBeNull();
    await expect(page.locator('pre')).toContainText('const example');
    await page.getByRole('link', { name: 'Echo', exact: true }).click();
    await expect(page).toHaveURL('https://preview.example/blog/');

    await page.goto('https://preview.example/blog/fixture-zeta/');
    await expect(
      page.getByRole('heading', { name: 'Fictional Zeta' }),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Play narration' }),
    ).toBeHidden();

    const withoutScripts = await browser.newContext({
      javaScriptEnabled: false,
    });
    try {
      const plain = await withoutScripts.newPage();
      await plain.route('https://preview.example/**', (route) =>
        route.fulfill({ contentType: 'text/html', body: html }),
      );
      await plain.goto(article);
      await expect(
        plain.getByRole('heading', { name: 'Fictional Alpha' }),
      ).toBeVisible();
      await expect(
        plain.getByRole('link', { name: 'Echo', exact: true }),
      ).toBeVisible();
      await expect(
        plain.getByRole('button', { name: 'Play narration' }),
      ).toBeHidden();
    } finally {
      await withoutScripts.close();
    }
  });
});

test('preview narration becomes playable across origins after retrying only the publisher', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await withBlogBuild(async ({ root, output, build, inject }) => {
    const site = 'https://preview-reader.example';
    const delivery = previewNarrationBase(
      'https://preview-audio.example',
      '42',
      'a'.repeat(40),
    );
    const locator = new URL('blog/fixture-alpha/narration.json', delivery);
    const article = `${site}/blog/fixture-alpha/`;
    await inject();
    for (const slug of ['fixture-old', 'fixture-zeta']) {
      await rm(join(root, 'src/content/blog', `${slug}.mdx`));
    }
    build(undefined, delivery.href);
    const assets = new Map<
      string,
      { value: string | Uint8Array; type: string }
    >();
    let requests = 0;
    let rejectManifest = true;
    const options = {
      deliveryBase: delivery,
      maySynthesize: (path: string) => path === '/blog/fixture-alpha/',
      readTarget: async () => site,
      async requestPage(url: URL) {
        return new Response(
          await outputText(output, `${url.pathname.slice(1)}index.html`),
          {
            headers: { 'content-type': 'text/html' },
          },
        );
      },
      async deliver(key: string, value: string | Uint8Array, type: string) {
        if (rejectManifest && type === 'application/json')
          throw new Error('Interrupted delivery');
        assets.set(`/${key}`, { value, type });
      },
      publication: {
        apiKey: mockSecret,
        voiceId: 'myvoice',
        voiceRevision: '1',
        store: memoryStore(),
        async request(url: string, init: RequestInit) {
          requests++;
          return fixtureSpeech(url, init);
        },
      },
    };
    await page.route(`${site}/**`, async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/blog/fixture-alpha/') {
        await route.fulfill({
          contentType: 'text/html',
          body: await outputText(output, 'blog/fixture-alpha/index.html'),
        });
      } else if (/^\/_astro\/[a-zA-Z0-9_.-]+$/.test(path)) {
        await route.fulfill({
          path: join(output, path.slice(1)),
          contentType: path.endsWith('.css')
            ? 'text/css'
            : 'application/javascript',
        });
      } else {
        await route.fulfill({ status: 404 });
      }
    });
    const origins = new Set<string>();
    await page.route(`${delivery.origin}/**`, async (route) => {
      const asset = assets.get(new URL(route.request().url()).pathname);
      const origin = route.request().headers().origin;
      if (origin) origins.add(origin);
      const headers = {
        'access-control-allow-origin': site,
        'cache-control': 'no-store',
      };
      if (!asset) {
        await route.fulfill({ status: 404, headers });
      } else if (typeof asset.value === 'string') {
        await route.fulfill({
          body: asset.value,
          headers,
          contentType: asset.type,
        });
      } else {
        const body = Buffer.from(asset.value);
        const start = Number(
          route
            .request()
            .headers()
            .range?.match(/bytes=(\d+)-/)?.[1] ?? 0,
        );
        await route.fulfill({
          status: 206,
          contentType: asset.type,
          headers: {
            ...headers,
            'accept-ranges': 'bytes',
            'content-range': `bytes ${start}-${body.length - 1}/${body.length}`,
          },
          body: body.subarray(start),
        });
      }
    });
    await expect(publishPreviewNarration(options)).rejects.toThrow(
      'Interrupted delivery',
    );
    const missingManifest = page.waitForResponse(
      (response) =>
        response.url() === locator.href && response.status() === 404,
    );
    await page.goto(article);
    await missingManifest;
    const player = page.locator('[data-narration-player]');
    await expect(player).toHaveAttribute('data-narration-player', locator.href);
    await expect(
      page.getByRole('heading', { name: 'Fictional Alpha' }),
    ).toBeVisible();
    await expect(player).toBeHidden();

    const previousRequests = requests;
    rejectManifest = false;
    await publishPreviewNarration(options);
    expect(requests).toBe(previousRequests);
    await page.reload();
    await expect(player).toHaveAttribute('data-narration-player', locator.href);
    await page.getByRole('button', { name: 'Play narration' }).click();
    const audio = page.locator('audio');
    await expect
      .poll(() =>
        audio.evaluate((element: HTMLAudioElement) => element.currentTime),
      )
      .toBeGreaterThan(0);
    expect(
      await audio.evaluate(
        (element: HTMLAudioElement) => new URL(element.currentSrc).origin,
      ),
    ).toBe(delivery.origin);
    await page.getByRole('button', { name: 'Pause narration' }).click();
    await expect(audio).toHaveJSProperty('paused', true);
    const slider = page.getByRole('slider', { name: 'Narration position' });
    const highlighted = () =>
      page.evaluate(() => {
        const range = CSS.highlights
          .get('narrated-word')
          ?.values()
          .next().value;
        return range instanceof Range ? range.toString() : '';
      });
    await slider.evaluate((input: HTMLInputElement) => {
      input.valueAsNumber = 1;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await expect.poll(highlighted).toBe('Alpha');
    await slider.focus();
    await page.keyboard.press('Home');
    await expect.poll(highlighted).toBe('Fictional');
    expect([...origins]).toEqual([site]);
  });
});

test('the same production article becomes playable on reload after independent recovery', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await withBlogBuild(async ({ root, output, build }) => {
    const requests: {
      text: string;
      delivery: string | undefined;
    }[] = [];
    const publication = {
      apiKey: mockSecret,
      voiceId: 'myvoice',
      voiceRevision: '1',
      store: memoryStore(),
      request(url: string, init: RequestInit) {
        const { text } = JSON.parse(String(init.body)) as { text: string };
        const cue = /^(\[[^\]]+\]) /u.exec(text);
        requests.push({
          text: text.slice(cue?.[0].length ?? 0),
          delivery: cue?.[1],
        });
        return fixtureSpeech(url, init);
      },
    };
    const voiceHash = await narrationVoiceHash(publication);
    const directed = [
      'where-maelstrom-fits',
      'maelstrom-open-source',
      'hello-maelstrom',
    ];
    for (const { id } of posts) {
      if (!directed.includes(id))
        await rm(join(root, 'src/content/blog', `${id}.mdx`));
    }
    build(undefined, undefined, { voiceHash, release: 'a'.repeat(40) });
    const origin = 'https://maelstrom-ai.co';
    const path = '/blog/maelstrom-open-source/';
    const location = origin + path;
    const assets = new Map<
      string,
      { value: string | Uint8Array; type: string }
    >();
    const html = await outputText(
      output,
      'blog/maelstrom-open-source/index.html',
    );
    let article = html;
    await page.route(`${origin}/**`, async (route) => {
      const requestPath = new URL(route.request().url()).pathname;
      if (requestPath === path) {
        await route.fulfill({ contentType: 'text/html', body: article });
      } else if (requestPath.startsWith('/_blog-narration/')) {
        const asset = assets.get(
          requestPath.replace('/_blog-narration/', 'production-delivery/'),
        );
        if (!asset) {
          await route.fulfill({
            status: 404,
            headers: { 'cache-control': 'no-store' },
          });
        } else if (typeof asset.value === 'string') {
          // A large valid JSON envelope must still enable the actual player.
          await route.fulfill({
            contentType: asset.type,
            body: asset.value.padEnd(2 * 1024 * 1024 + 1),
          });
        } else {
          const body = Buffer.from(asset.value);
          const start = Number(
            route
              .request()
              .headers()
              .range?.match(/bytes=(\d+)-/)?.[1] ?? 0,
          );
          await route.fulfill({
            status: 206,
            contentType: asset.type,
            body: body.subarray(start),
            headers: {
              'accept-ranges': 'bytes',
              'content-range': `bytes ${start}-${body.length - 1}/${body.length}`,
            },
          });
        }
      } else if (/^\/_astro\/[a-zA-Z0-9_.-]+$/.test(requestPath)) {
        await route.fulfill({ path: join(output, requestPath.slice(1)) });
      } else {
        await route.fulfill({ status: 404 });
      }
    });

    const manifestResponse = (status: number) =>
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname.startsWith(
            '/_blog-narration/manifests/',
          ) && response.status() === status,
      );
    const firstMiss = manifestResponse(404);
    await page.goto(location);
    await firstMiss;
    const play = page.getByRole('button', { name: 'Play narration' });
    await expect(
      page.getByRole('heading', {
        level: 1,
        name: 'Maelstrom is now open source',
      }),
    ).toBeVisible();
    await expect(play).toBeHidden();

    await recoverProductionNarration({
      publication,
      prioritizeRecent: true,
      requestPage: async (url) =>
        new Response(
          await outputText(output, `${url.pathname.slice(1)}index.html`),
          { headers: { 'content-type': 'text/html' } },
        ),
      async readDelivery() {
        return undefined;
      },
      async deliver(key, value, type) {
        assets.set(key, { value, type });
      },
    });
    let offset = 0;
    for (const slug of directed) {
      const source = parseNarrationHtml(
        await outputText(output, `blog/${slug}/index.html`),
      );
      const { text } = extractNarration(source);
      let spoken = '';
      const deliveries: (typeof requests)[number]['delivery'][] = [];
      while (offset < requests.length && spoken.length < text.length) {
        const request = requests[offset++];
        spoken += request.text;
        if (request.delivery) {
          deliveries.push(request.delivery);
        }
      }
      expect(spoken).toBe(text);
      expect(deliveries).toEqual([
        '[conversationally]',
        slug === 'where-maelstrom-fits' ? '[curious]' : '[explaining clearly]',
        slug === 'hello-maelstrom' ? '[curious]' : '[warmly]',
      ]);
    }
    expect(offset).toBe(requests.length);
    const nowReady = manifestResponse(200);
    await page.reload();
    await nowReady;
    await expect(page).toHaveURL(location);
    await play.click();
    const audio = page.locator('audio');
    await expect
      .poll(() =>
        audio.evaluate((element: HTMLAudioElement) => element.currentTime),
      )
      .toBeGreaterThan(0);
    const activeUrl = await audio.evaluate(
      (element: HTMLAudioElement) => element.currentSrc,
    );

    article = html.replace(
      'Maelstrom is now open source</h1>',
      'Edited title</h1>',
    );
    const newPage = await page.context().newPage();
    try {
      // Keep the first tab playing while a different release has no matching recording.
      await newPage.route(`${origin}/**`, (route) => {
        const url = new URL(route.request().url());
        if (url.pathname === path)
          return route.fulfill({ contentType: 'text/html', body: article });
        if (/^\/_astro\/[a-zA-Z0-9_.-]+$/.test(url.pathname))
          return route.fulfill({ path: join(output, url.pathname.slice(1)) });
        return route.fulfill({ status: 404 });
      });
      await newPage.goto(location);
      await expect(
        newPage.getByRole('heading', { level: 1, name: 'Edited title' }),
      ).toBeVisible();
      await expect(
        newPage.getByRole('button', { name: 'Play narration' }),
      ).toBeHidden();
      expect(
        await audio.evaluate((element: HTMLAudioElement) => element.currentSrc),
      ).toBe(activeUrl);
      await expect(audio).toHaveJSProperty('paused', false);
    } finally {
      await newPage.close();
    }
  });
});
