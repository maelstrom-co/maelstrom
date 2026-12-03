import { afterEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { Window } from 'happy-dom';

import {
  fixtureSpeech,
  memoryStore,
  mockSecret,
} from '../e2e/fixtures/blog/narration';
import {
  extractNarration,
  narrationDigest,
  narrationMediaPath,
  type NarrationManifest,
} from '../src/lib/blog-narration';
import {
  blogNarrator,
  narrationVoiceHash,
  parseNarrationHtml,
  publishNarration,
  publishNarrationArticle,
  splitNarration,
} from './blog-narration-publication';

const builds: string[] = [];
let calls = 0;
const input = {
  apiKey: mockSecret,
  voiceId: 'myvoice',
  voiceRevision: '1',
  limit: 24,
  async request(url: string, init: RequestInit) {
    calls++;
    return fixtureSpeech(url, init);
  },
};
const prose =
  'Text &amp; <em>ca</em>fé again. <a href="/unspoken">again</a> in print.';

async function build(body = prose) {
  const root = await mkdtemp(join(tmpdir(), 'narration-publication-'));
  builds.push(root);
  const article = join(root, 'blog/example/index.html');
  await mkdir(dirname(article), { recursive: true });
  await writeFile(join(root, 'blog/index.html'), '<h1>Archive</h1>');
  await writeFile(
    article,
    `<!doctype html><title>SEO metadata</title>
    <h1 data-narration-text>Visible title</h1>
    <p data-narration-text>First description.</p>
    <p>Unaffiliated author</p>
    <div data-narration-text><p>${body}</p>
    <pre>ignored block code</pre><span aria-hidden="true">hidden text</span>
    <video><a href="/fallback">Fallback video link</a></video>
    <p>Last heading 🐚. 2026.</p></div>`,
  );
  return root;
}

async function manifest(root: string): Promise<NarrationManifest> {
  return JSON.parse(
    await readFile(join(root, 'blog/example/narration.json'), 'utf8'),
  );
}

afterEach(async () => {
  for (const root of builds.splice(0))
    await rm(root, { recursive: true, force: true });
  calls = 0;
});

test('publication restores immutable media on a fresh runner and versions spoken edits and voice edits', async () => {
  const objects = new Map<string, string>();
  const first = await build();
  const spoken: string[] = [];
  await publishNarration(first, {
    ...input,
    store: memoryStore(objects),
    async request(url, init) {
      spoken.push(JSON.parse(String(init.body)).text);
      return input.request(url, init);
    },
  });
  const initial = await manifest(first);
  const transcript = spoken.join('');
  expect(transcript).toBe(
    'Visible title First description. Text & café again. again in print. Last heading 🐚. 2026.',
  );
  expect(initial.chunks.length).toBeGreaterThan(1);
  expect(calls).toBe(initial.chunks.length);
  expect(
    initial.chunks.flatMap((chunk) =>
      chunk.words.map(({ from, to }) => transcript.slice(from, to)),
    ),
  ).toEqual([
    'Visible',
    'title',
    'First',
    'description',
    'Text',
    'café',
    'again',
    'again',
    'in',
    'print',
    'Last',
    'heading',
    '2026',
  ]);
  expect(JSON.stringify(initial)).not.toContain(mockSecret);

  // Older complete cache entries have no per-chunk attempt records.
  for (const key of objects.keys()) {
    if (key.startsWith('blog-narration-attempts/')) objects.delete(key);
  }
  const fresh = await build();
  await publishNarration(fresh, { ...input, store: memoryStore(objects) });
  expect(await manifest(fresh)).toEqual(initial);
  expect(calls).toBe(initial.chunks.length);
  for (const [index, chunk] of initial.chunks.entries()) {
    const path = narrationMediaPath(initial.version, index);
    const audio = await readFile(join(fresh, path));
    expect(audio).toEqual(await readFile(join(first, path)));
    expect(audio.toString('ascii', 0, 4)).toBe('RIFF');
    expect((audio.length - 44) / 32_000).toBe(chunk.duration);
    expect(audio.includes(mockSecret)).toBe(false);
  }

  const edit = await build(prose.replace('print', 'speech'));
  await publishNarration(edit, { ...input, store: memoryStore(objects) });
  expect((await manifest(edit)).version).not.toBe(initial.version);
  expect(calls).toBeGreaterThan(initial.chunks.length);
  const callsAfterEdit = calls;
  await publishNarration(await build(), {
    ...input,
    store: memoryStore(objects),
  });
  expect(calls).toBe(callsAfterEdit);

  const changedVoice = await build();
  const replacement = { ...input, voiceId: blogNarrator.voiceId };
  expect(await narrationVoiceHash(replacement)).not.toBe(
    await narrationVoiceHash(input),
  );
  await publishNarration(changedVoice, {
    ...replacement,
    store: memoryStore(objects),
    async request(url, init) {
      calls++;
      return fixtureSpeech(url, init, replacement.voiceId);
    },
  });
  expect((await manifest(changedVoice)).version).not.toBe(initial.version);
  expect(calls).toBe(callsAfterEdit + initial.chunks.length);
});

test('the v4 model regenerates unchanged prose without reusing or replacing v2 media', async () => {
  const text = 'An unchanged article.';
  const textHash = await narrationDigest(text);
  const v2Config = {
    algorithm: 2,
    synthesis: {
      model_id: 'eleven_multilingual_v2',
      apply_text_normalization: 'auto',
      voice_settings: {
        similarity_boost: 0.75,
        use_speaker_boost: true,
        speed: 1.04,
        stability: 0.38,
        style: 0.2,
      },
    },
    format: 'pcm_16000',
    limit: 3_000,
    voiceId: 'z6zqEwo6ZfPIjLgH6K2P',
    voiceRevision: '1',
  };
  const v2Voice = await narrationDigest(JSON.stringify(v2Config));
  const v2Version = await narrationDigest(
    JSON.stringify({ textHash, direction: [], ...v2Config }),
  );
  const v2CacheKey = `blog-narration/${v2Version}/manifest.json`;
  const v2Manifest = JSON.stringify({
    version: v2Version,
    textHash,
    chunks: [],
  });
  const objects = new Map([[v2CacheKey, v2Manifest]]);
  const media: string[] = [];
  let published: NarrationManifest | undefined;
  let requests = 0;
  await publishNarrationArticle(
    text,
    {
      ...blogNarrator,
      apiKey: mockSecret,
      store: memoryStore(objects),
      request(url, init) {
        requests++;
        expect(url).toBe(
          'https://api.elevenlabs.io/v1/text-to-speech/Vs5CmVCVJwW4odQS2pVf/with-timestamps?output_format=pcm_16000',
        );
        expect(init.method).toBe('POST');
        expect(JSON.parse(String(init.body))).toEqual({
          model_id: 'eleven_v4',
          apply_text_normalization: 'auto',
          text,
        });
        return fixtureSpeech(url, init, blogNarrator.voiceId);
      },
    },
    {
      async writeAudio(path) {
        media.push(path);
      },
      async writeManifest(json) {
        published = JSON.parse(json);
      },
    },
  );
  expect(requests).toBe(1);
  expect(await narrationVoiceHash(blogNarrator)).not.toBe(v2Voice);
  expect(published?.textHash).toBe(textHash);
  expect(published?.version).not.toBe(v2Version);
  if (!published) throw new Error('Missing v4 manifest');
  expect(media).toEqual([narrationMediaPath(published.version, 0)]);
  expect(objects.get(v2CacheKey)).toBe(v2Manifest);
});

test('a trusted cue can direct bracketed prose without acting on authored instructions', async () => {
  const opening = 'Maelstrom is now open source A brief announcement. ';
  const passage =
    'With Maelstrom, you build the components and decide what they can do. [whispers] Café 🐚 today.';
  const text = opening + passage;
  const providerPassage = passage.replace('[whispers]', '“whispers”');
  const prefix = '[conversationally] ';

  for (const alignedPassage of [
    prefix + providerPassage,
    providerPassage,
    providerPassage.replace('“whispers” ', ''),
    passage,
  ]) {
    const objects = new Map<string, string>();
    const costs: number[] = [];
    let requests = 0;
    let published: NarrationManifest | undefined;
    const publication = publishNarrationArticle(
      text,
      {
        ...input,
        limit: undefined,
        store: memoryStore(objects),
        async beforeSynthesis(characters) {
          costs.push(characters);
        },
        async beforeSend(characters) {
          costs.push(characters);
        },
        request(url, init) {
          if (requests++ === 0) {
            expect(JSON.parse(String(init.body)).text).toBe(opening);
            return fixtureSpeech(url, init);
          }
          const payload = JSON.parse(String(init.body));
          expect(payload.text).toBe(prefix + providerPassage);
          return fixtureSpeech(url, {
            ...init,
            body: JSON.stringify({ ...payload, text: alignedPassage }),
          });
        },
      },
      {
        async writeAudio() {},
        async writeManifest(json) {
          published = JSON.parse(json);
        },
      },
    );

    if (alignedPassage.endsWith(providerPassage)) {
      await publication;
      if (!published) throw new Error('Missing directed manifest');
      expect(published.textHash).toBe(await narrationDigest(text));
      const words = published.chunks[1].words;
      const cueCharacters = alignedPassage.startsWith(prefix)
        ? prefix.length
        : 0;
      expect(words[0]).toMatchObject({
        from: opening.length,
        start: cueCharacters * 0.085,
      });
      expect(
        words.slice(-3).map(({ from, to }) => text.slice(from, to)),
      ).toEqual(['whispers', 'Café', 'today']);
      expect(words.at(-1)?.start).toBe(
        (cueCharacters +
          [...passage.slice(0, passage.indexOf('today'))].length) *
          0.085,
      );
    } else {
      await expect(publication).rejects.toThrow('Held narration');
      expect(published).toBeUndefined();
      expect(
        [...objects.keys()].some(
          (key) => key.startsWith('blog-narration/') && key.endsWith('/1.json'),
        ),
      ).toBe(false);
    }

    expect(requests).toBe(2);
    const cost = prefix.length + passage.length;
    expect(costs).toEqual([opening.length, opening.length, cost, cost]);
  }
});

test('literal bracket controls in inline code remain words across undirected chunk boundaries', async () => {
  const root = await build(
    '<code>[[sighs] then [whispers]]</code> 🐚 <em>café</em> today.',
  );
  const sent: string[] = [];
  await publishNarration(root, {
    ...input,
    limit: 12,
    store: memoryStore(),
    request(url, init) {
      sent.push(JSON.parse(String(init.body)).text);
      return fixtureSpeech(url, init);
    },
  });
  const source =
    'Visible title First description. [[sighs] then [whispers]] 🐚 café today. Last heading 🐚. 2026.';
  expect(sent.join('')).toBe(
    'Visible title First description. ““sighs” then “whispers”” 🐚 café today. Last heading 🐚. 2026.',
  );
  expect(
    sent.some((chunk) => chunk.includes('““sighs” then “whispers””')),
  ).toBe(false);
  const published = await manifest(root);
  expect(published.textHash).toBe(await narrationDigest(source));
  expect(
    published.chunks.flatMap((chunk) =>
      chunk.words.map(({ from, to }) => source.slice(from, to)),
    ),
  ).toEqual([
    'Visible',
    'title',
    'First',
    'description',
    'sighs',
    'then',
    'whispers',
    'café',
    'today',
    'Last',
    'heading',
    '2026',
  ]);
});

test('a failed chunk write leaves no manifest and a retry reuses independently committed chunks', async () => {
  const objects = new Map<string, string>();
  const store = memoryStore(objects);
  const root = await build();
  await expect(
    publishNarration(root, {
      ...input,
      store: {
        ...store,
        async put(key, value) {
          if (key.endsWith('/1.json')) throw new Error('transient write');
          await store.put(key, value);
        },
      },
    }),
  ).rejects.toThrow('transient write');
  expect(
    [...objects.keys()].filter((key) => key.startsWith('blog-narration/')),
  ).toHaveLength(1);
  expect(calls).toBe(2);
  await expect(manifest(root)).rejects.toThrow();

  const retry = await build();
  await publishNarration(retry, { ...input, store });
  expect(calls).toBe((await manifest(retry)).chunks.length);
});

test('authorization and committed-media read failures cannot cause another paid request', async () => {
  const root = await build();
  await expect(
    publishNarration(root, {
      ...input,
      store: {
        ...memoryStore(),
        async get() {
          throw new Error('forbidden');
        },
      },
    }),
  ).rejects.toThrow('forbidden');
  expect(calls).toBe(0);

  const objects = new Map<string, string>();
  await publishNarration(root, { ...input, store: memoryStore(objects) });
  const current = await manifest(root);
  const key = `blog-narration/${current.version}/0.json`;
  const stored = objects.get(key);
  if (!stored) throw new Error('Missing fixture chunk');
  const incomplete = JSON.parse(stored);
  incomplete.timing.words.shift();
  objects.set(key, JSON.stringify(incomplete));
  const corrupt = await build();
  await expect(
    publishNarration(corrupt, { ...input, store: memoryStore(objects) }),
  ).rejects.toThrow('word offsets do not match');
  expect(calls).toBe(current.chunks.length);
  await expect(manifest(corrupt)).rejects.toThrow();

  objects.delete(key);
  const fresh = await build();
  await expect(
    publishNarration(fresh, { ...input, store: memoryStore(objects) }),
  ).rejects.toThrow('missing audio');
  expect(calls).toBe(current.chunks.length);
  await expect(manifest(fresh)).rejects.toThrow();
});

test('invalid provider data cannot create a durable audio chunk or a playable article', async () => {
  for (const corruption of ['text', 'time', 'media']) {
    const root = await build();
    const objects = new Map<string, string>();
    await expect(
      publishNarration(root, {
        ...input,
        store: memoryStore(objects),
        async request(url, init) {
          const response = await fixtureSpeech(url, init);
          const data = await response.json();
          if (corruption === 'text') data.alignment.characters[0] = 'wrong';
          if (corruption === 'time')
            data.alignment.character_end_times_seconds[0] = -1;
          if (corruption === 'media') data.audio_base64 = 'AQ==';
          return Response.json(data);
        },
      }),
    ).rejects.toThrow();
    expect(
      [...objects.keys()].some((key) => key.startsWith('blog-narration/')),
    ).toBe(false);
    await expect(manifest(root)).rejects.toThrow();
  }
});

test('oversized words split without dropping text or breaking a Unicode surrogate pair', () => {
  const text = `💡${'𐐀'.repeat(24)} tail`;
  const chunks = splitNarration(text, 3);
  expect(chunks.map((chunk) => chunk.text).join('')).toBe(text);
  expect(
    chunks.every(
      (chunk) => chunk.text.length <= 3 && chunk.text.isWellFormed(),
    ),
  ).toBe(true);
});

test('v4 trailing punctuation may overrun the PCM without extending a spoken word', async () => {
  const text = 'What matters? ';
  for (const change of ['padding', 'word', 'unordered padding']) {
    const objects = new Map<string, string>();
    let manifest: NarrationManifest | undefined;
    const result = publishNarrationArticle(
      text,
      {
        ...input,
        store: memoryStore(objects),
        async request(url, init) {
          const response = await fixtureSpeech(url, init);
          const data = await response.json();
          const duration = atob(data.audio_base64).length / 32_000;
          const {
            character_end_times_seconds: ends,
            character_start_times_seconds: starts,
          } = data.alignment;
          const punctuation = text.length - 2;
          const tailEnd = duration + 0.16;
          ends[punctuation - 1] =
            change === 'word' ? duration + 0.06 : duration - 0.16;
          starts[punctuation] = ends[punctuation - 1];
          ends[punctuation] = tailEnd;
          starts[punctuation + 1] = tailEnd;
          ends[punctuation + 1] =
            change === 'unordered padding' ? duration + 0.08 : tailEnd;
          return Response.json(data);
        },
      },
      {
        async writeAudio() {},
        async writeManifest(json) {
          manifest = JSON.parse(json);
        },
      },
    );
    if (change === 'padding') {
      await result;
      if (!manifest) throw new Error('Missing narration manifest');
      const chunk = manifest.chunks[0];
      expect(chunk.words.at(-1)?.end).toBe(chunk.duration - 0.16);
    } else {
      await expect(result).rejects.toThrow('Held narration');
      expect(manifest).toBeUndefined();
    }
  }
});

test('a source word with no usable timing cannot poison the durable cache', async () => {
  for (const collapsedCharacters of [7, Number.POSITIVE_INFINITY]) {
    const root = await build();
    const objects = new Map<string, string>();
    const store = memoryStore(objects);
    await expect(
      publishNarration(root, {
        ...input,
        store,
        async request(url, init) {
          const response = await fixtureSpeech(url, init);
          const data = await response.json();
          for (const times of [
            data.alignment.character_start_times_seconds,
            data.alignment.character_end_times_seconds,
          ])
            times.fill(0, 0, collapsedCharacters);
          return Response.json(data);
        },
      }),
    ).rejects.toThrow('Held narration');
    expect(
      [...objects.keys()].some((key) => key.startsWith('blog-narration/')),
    ).toBe(false);
    await expect(manifest(root)).rejects.toThrow();
    await expect(publishNarration(root, { ...input, store })).rejects.toThrow(
      'Held narration',
    );
    expect(calls).toBe(0);
  }
});

test('a fitting word stays intact when the preceding boundary is near the start', () => {
  const text = 'a abcdefghi end';
  const chunks = splitNarration(text, 10);
  expect(chunks.map((chunk) => chunk.text).join('')).toBe(text);
  expect(
    chunks.flatMap((chunk) =>
      chunk.words.map(({ from, to }) => text.slice(from, to)),
    ),
  ).toEqual(['a', 'abcdefghi', 'end']);
});

test('hidden blocks intentionally join adjacent text to preserve the recording hash', async () => {
  const plain = extractNarration(
    parseNarrationHtml('<p data-narration-text>AB</p>'),
  );
  for (const hidden of [
    '<div hidden>note</div>',
    '<div style="display:none">note</div>',
    '<div style="visibility:hidden">note</div>',
  ]) {
    const { document } = new Window();
    document.body.innerHTML = `<article data-narration-text>A${hidden}B</article>`;
    const edited = extractNarration(document as unknown as Document);
    expect(edited.text).toBe('AB');
    expect(await narrationDigest(edited.text)).toBe(
      await narrationDigest(plain.text),
    );
    const range = edited.range(0, 2);
    expect(range?.startContainer.textContent).toBe('A');
    expect(range?.startOffset).toBe(0);
    expect(range?.endContainer.textContent).toBe('B');
    expect(range?.endOffset).toBe(1);
  }
  const visible = extractNarration(
    parseNarrationHtml(
      '<article data-narration-text>A<pre>skip</pre>B</article>',
    ),
  );
  expect(visible.text).toBe('A B');
});
