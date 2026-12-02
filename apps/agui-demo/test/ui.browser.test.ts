import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { RunAgentInputSchema } from '@ag-ui/core/schemas';
import { createEngine } from '@maelstrom-co/engine';
import { ok, TilingResponseSchema } from '@maelstrom-co/protocol';
import {
  chromium,
  expect as browserExpect,
  type Browser,
} from '@playwright/test';
import { fakeText } from '@tanstack/ai/testing';
import { build, createServer, preview, type ViteDevServer } from 'vite';

import {
  installGoalVoiceWire,
  voiceAnswer,
} from '../../demo/e2e/fixtures/goal-voice-wire';
import { LocalWorkspaceHost } from '../src/server/http-host';

let server: ViteDevServer | undefined;
let browser: Browser;
let url: string;
let hosted: Awaited<ReturnType<typeof preview>> | undefined;
let hostedOutput: string | undefined;
const records = { revision: 0, journal: [], tasks: [], calendar: [] };
const review = {
  needsReconciliation: true,
  records,
  operations: [],
  storage: 'memory',
};

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

beforeAll(
  () =>
    startWithCleanup(async () => {
      server = await createServer({
        configFile: `${import.meta.dirname}/../vite.config.ts`,
        server: { port: 0, host: '127.0.0.1', open: false, hmr: false },
      });
      await server.listen();
      const localUrl = server.resolvedUrls?.local[0];
      if (!localUrl)
        throw new Error('Vite did not expose the development URL.');
      url = localUrl;
      hostedOutput = await mkdtemp(join(tmpdir(), 'agui-hosted-browser-'));
      const configFile = `${import.meta.dirname}/../vite.config.ts`;
      await build({ configFile, build: { outDir: hostedOutput } });
      hosted = await preview({
        configFile,
        build: { outDir: hostedOutput },
        preview: { port: 0, host: '127.0.0.1', open: false, proxy: {} },
      });
      browser = await chromium.launch({ headless: true });
    }, closeFixture),
  30_000,
);

afterAll(closeFixture);

async function startWithCleanup(
  start: () => Promise<void>,
  close: () => Promise<void>,
) {
  try {
    await start();
  } catch (error) {
    try {
      await close();
    } catch (cleanupError) {
      console.error(
        'Browser fixture cleanup failed during startup.',
        cleanupError,
      );
    }
    throw error;
  }
}

async function closeFixture() {
  const devServer = server;
  const previewServer = hosted;
  const output = hostedOutput;
  server = undefined;
  hosted = undefined;
  hostedOutput = undefined;
  const failed = (
    await Promise.allSettled([
      browser?.close(),
      devServer?.close(),
      previewServer?.close(),
    ])
  ).flatMap((result) =>
    result.status === 'rejected' ? [result.reason as unknown] : [],
  );
  if (output)
    await rm(output, { recursive: true, force: true }).catch(
      (error: unknown) => {
        failed.push(error);
      },
    );
  if (failed.length)
    throw new AggregateError(failed, 'Browser fixture cleanup failed.');
}

test('browser startup reports the original error even when cleanup rejects', async () => {
  const startupError = new Error('Fixture startup failed.');
  const cleanupError = new Error('Fixture cleanup failed.');
  const log = spyOn(console, 'error').mockImplementation(() => {});
  try {
    await expect(
      startWithCleanup(
        async () => {
          throw startupError;
        },
        async () => {
          throw cleanupError;
        },
      ),
    ).rejects.toBe(startupError);
    expect(log).toHaveBeenCalledWith(
      'Browser fixture cleanup failed during startup.',
      cleanupError,
    );
  } finally {
    log.mockRestore();
  }
});

for (const mode of ['local', 'hosted'] as const) {
  test.each(['text', 'voice', 'retired-voice'] as const)(
    `dedicated ${mode} %s reaches only the default external goal owner`,
    async (source) => {
      const entry = mode === 'local' ? url : hosted?.resolvedUrls?.local[0];
      if (!entry) throw new Error('Vite did not expose the preview URL.');
      const address = new URL(entry);
      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        serviceWorkers: 'block',
      });
      const page = await context.newPage();
      const token = `workspace-${mode}-${source}-${crypto.randomUUID()}`;
      const message = 'The workspace fixture answered this request.';
      const goals: { id: string; parent?: string; matches: boolean }[] = [];
      const sockets: string[] = [];
      const unexpected: string[] = [];
      const entered = deferred();
      const release = deferred();
      const terminal = deferred();
      const model = Object.assign(fakeText(), {
        supportsCombinedToolsAndSchema: () => true,
      });
      model.setResponses([
        async () => {
          entered.resolve();
          await release.promise;
          return { text: JSON.stringify({ status: 'completed', message }) };
        },
      ]);
      const host = new LocalWorkspaceHost(address.origin, {
        adapter: () => model,
        voiceExchange: () => async () => voiceAnswer,
        engine: () =>
          createEngine({
            retry: false,
            planner: async ({ request }) =>
              ok(
                TilingResponseSchema.parse({
                  type: 'plan',
                  layout: request.layout,
                  executionPlan: [],
                  rationale: 'Fixture resize',
                  userMessage: 'Workspace ready.',
                }),
              ),
          }),
      });
      await context.routeWebSocket('**/*', (socket) => {
        const target = new URL(socket.url());
        if (
          mode === 'local' &&
          target.host === address.host &&
          target.pathname === '/' &&
          target.searchParams.has('token')
        ) {
          socket.connectToServer();
          return;
        }
        sockets.push(target.pathname);
        socket.close();
      });
      await context.route('**/*', async (route) => {
        const request = route.request();
        const target = new URL(request.url());
        if (target.origin !== address.origin) {
          unexpected.push(`${target.origin}${target.pathname}`);
          return route.abort();
        }
        if (!target.pathname.startsWith('/api/')) return route.continue();
        if (
          !target.pathname.startsWith('/api/workspace/') &&
          target.pathname !== '/api/goal'
        ) {
          unexpected.push(target.pathname);
          return route.abort();
        }
        if (target.pathname === '/api/goal') {
          const input = RunAgentInputSchema.parse(request.postDataJSON());
          goals.push({
            id: input.runId,
            parent: input.parentRunId,
            matches: input.messages.some(
              (item) =>
                item.role === 'user' && String(item.content).startsWith(token),
            ),
          });
        }
        const response = await host.fetch(
          new Request(request.url(), {
            method: request.method(),
            headers: await request.allHeaders(),
            body: request.postData() ?? undefined,
          }),
        );
        await route.fulfill({
          status: response.status,
          headers: Object.fromEntries(response.headers),
          body: await response.text(),
        });
        if (target.pathname === '/api/goal') terminal.resolve();
      });
      if (source !== 'text') await page.addInitScript(installGoalVoiceWire);
      try {
        await page.goto(address.href);
        await page.getByLabel('OpenAI API key').fill('sk-test-only-key');
        await page.getByRole('button', { name: 'Open workspace' }).click();
        const goal = page.getByRole('textbox', { name: 'Workspace goal' });
        await browserExpect(goal).toBeEnabled();
        if (source === 'text') {
          await goal.fill(token);
          await goal.press('Enter');
        } else {
          await page.getByRole('button', { name: 'Start GPT-Live' }).click();
          await page.waitForFunction(
            () => window.__goalVoiceWire.ready === 1,
            undefined,
            { timeout: 5000 },
          );
          await page.evaluate(
            (text) => window.__goalVoiceWire.emit(text, 'first'),
            token,
          );
        }
        await entered.promise;
        if (source !== 'text') {
          await page.evaluate(
            (text) => window.__goalVoiceWire.emit(text, 'first'),
            token,
          );
          if (source === 'retired-voice') {
            await page.getByRole('button', { name: 'Stop GPT-Live' }).click();
          }
        }
        await page.setViewportSize({ width: 1360, height: 880 });
        release.resolve();
        await terminal.promise;
        await browserExpect(
          page.getByText(message, { exact: true }),
        ).toBeVisible();
        if (source === 'voice') {
          await browserExpect
            .poll(() => page.evaluate(() => window.__goalVoiceWire.calls))
            .toMatchObject([
              {
                generation: 1,
                id: 'first',
                output: expect.stringContaining(message),
              },
            ]);
        } else if (source === 'retired-voice') {
          await browserExpect(goal).toBeEnabled();
          expect(
            await page.evaluate(() => window.__goalVoiceWire.calls),
          ).toEqual([]);
        }
        expect(goals).toEqual([
          { id: expect.any(String), parent: undefined, matches: true },
        ]);
        expect(sockets).toEqual([]);
        expect(unexpected).toEqual([]);
        expect(model.state.callCount).toBe(1);
      } finally {
        release.resolve();
        await context.close();
      }
    },
    25_000,
  );
}

test('a ready replacement GPT-Live session never receives the retired result', async () => {
  // The workspace UI only lets a visitor restart voice when its goal is idle.
  // Mount the same VoicePanel with a held goal to exercise retirement during delivery.
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  const entered = deferred();
  const release = deferred();
  const pathname = '/voice-retirement-fixture';
  const fixtureUrl = new URL(pathname, url).href;
  if (!server) throw new Error('Vite development fixture is unavailable.');
  const html = await server.transformIndexHtml(
    pathname,
    '<!doctype html><html><head></head><body><div id="root"></div><script type="module" src="/test/voice-retirement.fixture.tsx"></script></body></html>',
  );
  await page.addInitScript(installGoalVoiceWire);
  await page.route(fixtureUrl, (route) =>
    route.fulfill({ contentType: 'text/html', body: html }),
  );
  await page.route('**/api/workspace/voice', (route) =>
    route.fulfill({ status: 201, json: voiceAnswer }),
  );
  await page.route('**/fixture-voice-goal', async (route) => {
    const goal = route.request().postData();
    if (goal === 'Retired goal') {
      entered.resolve();
      await release.promise;
    }
    await route.fulfill({
      json: {
        status: 'completed',
        message: `${goal} settled.`,
        applications: [],
      },
    });
  });
  try {
    await page.goto(fixtureUrl);
    await page.getByRole('button', { name: 'Start GPT-Live' }).click();
    await page.waitForFunction(() => window.__goalVoiceWire.ready === 1);
    await page.evaluate(() =>
      window.__goalVoiceWire.emit('Retired goal', 'retired'),
    );
    await entered.promise;
    await page.getByRole('button', { name: 'Stop GPT-Live' }).click();
    await page.getByRole('button', { name: 'Start GPT-Live' }).click();
    await page.waitForFunction(() => window.__goalVoiceWire.ready === 2);
    release.resolve();
    await browserExpect(page.getByText('Retired goal settled.')).toBeVisible();
    expect(await page.evaluate(() => window.__goalVoiceWire.calls)).toEqual([]);
    await page.evaluate(() =>
      window.__goalVoiceWire.emit('Active goal', 'active'),
    );
    await browserExpect
      .poll(() => page.evaluate(() => window.__goalVoiceWire.calls))
      .toMatchObject([
        {
          generation: 2,
          id: 'active',
          output: expect.stringContaining('Active goal settled.'),
        },
      ]);
  } finally {
    release.resolve();
    await context.close();
  }
}, 20_000);

test('discloses generated speech before the user starts GPT-Live', async () => {
  const page = await browser.newPage();
  try {
    await page.route('**/api/workspace/bootstrap', (route) =>
      route.fulfill({
        json: {
          needsReconciliation: false,
          records,
          bindingId: 'voice-binding',
          sessionId: 'voice-session',
          threadId: 'voice-thread',
          storage: 'memory',
        },
      }),
    );
    await page.goto(url);
    await page.getByLabel('OpenAI API key').fill('sk-test-only-key');
    await page.getByRole('button', { name: 'Open workspace' }).click();
    const panel = page.getByRole('region', { name: 'GPT-Live voice' });
    await browserExpect(
      panel.getByRole('button', { name: 'Start GPT-Live' }),
    ).toBeVisible();
    await browserExpect(
      panel.getByText('AI-generated voice', { exact: true }),
    ).toBeVisible();
  } finally {
    await page.close();
  }
}, 20_000);

test.each(['session', 'review', 'error'])(
  'bootstrap %s settles before reset or another bootstrap can start',
  async (outcome) => {
    const page = await browser.newPage();
    page.setDefaultTimeout(3000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const pending = deferred();
    const reset = deferred();
    let opens = 0;
    let resets = 0;
    const bootstrapCookies: string[] = [];
    const resetCookies: string[] = [];
    try {
      await page.route('**/api/workspace/bootstrap', async (route) => {
        opens++;
        bootstrapCookies.push(route.request().headers().cookie ?? '');
        if (opens === 2) {
          await pending.promise;
          return route.fulfill({
            status: outcome === 'error' ? 503 : 200,
            headers:
              outcome === 'error'
                ? { 'x-workspace-recovery': 'error-proof' }
                : {
                    'x-workspace-recovery': 'review-proof',
                    'Set-Cookie':
                      'agui_local_route=synthetic-old; Path=/; HttpOnly; SameSite=Strict',
                  },
            json:
              outcome === 'session'
                ? {
                    needsReconciliation: false,
                    records,
                    bindingId: 'current-binding',
                    sessionId: 'current-session',
                    threadId: 'current-thread',
                    storage: 'memory',
                  }
                : review,
          });
        }
        return route.fulfill({
          json: review,
          headers: {
            'x-workspace-recovery': 'initial-proof',
            'Set-Cookie': `agui_local_route=${opens === 1 ? 'synthetic-old' : 'synthetic-new'}; Path=/; HttpOnly; SameSite=Strict`,
          },
        });
      });
      await page.route('**/api/workspace/reset', async (route) => {
        resets++;
        resetCookies.push(route.request().headers().cookie ?? '');
        const headers = new Headers(route.request().headers());
        expect(headers.get('x-workspace-binding')).toBe(
          outcome === 'session' ? 'current-binding' : null,
        );
        expect(headers.get('x-workspace-recovery')).toBe(
          outcome === 'session' ? null : `${outcome}-proof`,
        );
        await reset.promise;
        await route.fulfill({
          json: {},
          headers: {
            'Set-Cookie': 'agui_local_route=; Path=/; HttpOnly; Max-Age=0',
          },
        });
      });
      await page.route('**/api/workspace/exchange', (route) =>
        route.fulfill({
          status: 409,
          json: { error: { code: 'BINDING_RETIRED' } },
        }),
      );
      await page.goto(url);
      await page.getByLabel('OpenAI API key').fill('sk-test-only-key');
      await page.getByRole('button', { name: 'Open workspace' }).click();
      await browserExpect(
        page.getByRole('button', { name: 'Reconcile and continue' }),
      ).toBeEnabled();
      // All three events run before React can commit the first busy state.
      await page.evaluate(() => {
        const form = document.querySelector('form')!;
        const reset = [...document.querySelectorAll('button')].find(
          (button) => button.textContent === 'Reset workspace',
        )!;
        form.dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true }),
        );
        form.dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true }),
        );
        reset.click();
      });
      await browserExpect.poll(() => opens).toBe(2);
      await browserExpect(
        page.getByRole('button', { name: 'Reset workspace' }),
      ).toBeDisabled();
      await browserExpect(
        page.getByRole('button', { name: 'Opening…' }),
      ).toBeDisabled();
      await page
        .getByRole('button', { name: 'Reset workspace' })
        .dispatchEvent('click');
      await page.getByLabel('OpenAI API key').press('Enter');
      expect(opens).toBe(2);
      expect(resets).toBe(0);
      pending.resolve();
      await browserExpect(
        page.getByRole('button', { name: 'Reset workspace' }),
      ).toBeEnabled();
      if (outcome === 'session') {
        await browserExpect(
          page.getByRole('button', { name: 'Inspect and reconcile' }),
        ).toBeVisible();
      } else if (outcome === 'error') {
        await browserExpect(page.getByRole('alert')).toContainText(
          'could not be opened',
        );
      } else {
        await browserExpect(
          page.getByRole('button', { name: 'Reconcile and continue' }),
        ).toBeEnabled();
      }
      // Exercise reset admission and a conflicting open in the same event turn.
      await page.evaluate(() => {
        const buttons = [...document.querySelectorAll('button')];
        const reset = buttons.find(
          (button) => button.textContent === 'Reset workspace',
        )!;
        reset.click();
        reset.click();
        const form = document.querySelector('.setup-panel form');
        if (form)
          form.dispatchEvent(
            new Event('submit', { bubbles: true, cancelable: true }),
          );
        else
          buttons
            .find((button) => button.textContent === 'Inspect and reconcile')!
            .click();
      });
      await browserExpect.poll(() => resets).toBe(1);
      await browserExpect(
        page.getByRole('button', { name: 'Reset workspace' }),
      ).toBeDisabled();
      if (outcome !== 'session') {
        await browserExpect(
          page.getByRole('button', { name: 'Reconcile and continue' }),
        ).toBeDisabled();
        await page.getByLabel('OpenAI API key').press('Enter');
      }
      expect(opens).toBe(2);
      reset.resolve();
      await browserExpect(page.getByText('Open your workspace')).toBeVisible();
      await browserExpect(page.locator('.workspace-chart')).toHaveCount(0);
      await browserExpect(page.locator('pre')).toHaveCount(0);
      await browserExpect(page.getByRole('alert')).toHaveCount(0);
      await browserExpect(
        page.getByRole('button', { name: 'Open workspace' }),
      ).toBeEnabled();
      if (process.env.UI_ARTIFACT_DIR) {
        await page.screenshot({
          path: `${process.env.UI_ARTIFACT_DIR}/445-${outcome}.png`,
        });
      }
      await page.getByRole('button', { name: 'Open workspace' }).click();
      await browserExpect(
        page.getByText('Inspect before continuing'),
      ).toBeVisible();
      expect(opens).toBe(3);
      expect(resets).toBe(1);
      expect(resetCookies).toEqual(['agui_local_route=synthetic-old']);
      expect(bootstrapCookies).toEqual([
        '',
        'agui_local_route=synthetic-old',
        '',
      ]);
      expect(errors).toEqual([]);
    } finally {
      pending.resolve();
      reset.resolve();
      await page.close();
    }
  },
  20_000,
);

test('a stale tab must inspect again before it can reset a shared workspace', async () => {
  const context = await browser.newContext();
  const origin = new URL(url).origin;
  const host = new LocalWorkspaceHost(origin);
  try {
    await context.route('**/api/workspace/*', async (route) => {
      const req = route.request();
      if (new URL(req.url()).pathname === '/api/workspace/exchange')
        return route.fulfill({ status: 409, json: {} });
      const response = await host.fetch(
        new Request(req.url(), {
          headers: await req.allHeaders(),
          method: req.method(),
          body: req.postData(),
        }),
      );
      return route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: await response.text(),
      });
    });
    const pages = [await context.newPage(), await context.newPage()];
    for (const page of pages) {
      await page.goto(url);
      await page.getByLabel('OpenAI API key').fill('sk-test-only-key');
      await page.getByRole('button', { name: 'Open workspace' }).click();
      if (page === pages[1])
        await page
          .getByRole('button', { name: 'Reconcile and continue' })
          .click();
      await browserExpect(page.locator('.workspace-chart')).toBeVisible();
    }
    await pages[0].getByRole('button', { name: 'Reset workspace' }).click();
    await browserExpect(pages[0].getByRole('alert')).toContainText(
      'inspect the workspace again',
    );
    await browserExpect(
      pages[0].getByRole('button', { name: 'Reset workspace' }),
    ).toHaveCount(0);
    await pages[1].getByRole('button', { name: 'Reset workspace' }).click();
    await browserExpect(
      pages[1].getByText('Open your workspace'),
    ).toBeVisible();
    expect(
      (await context.cookies()).filter(
        ({ name }) => name === 'agui_local_workspace',
      ),
    ).toEqual([]);
  } finally {
    await context.close();
  }
}, 20_000);

test.each(['http', 'network'])(
  'a reset %s failure releases admission for a successful retry',
  async (failure) => {
    const page = await browser.newPage();
    page.setDefaultTimeout(3000);
    let resets = 0;
    try {
      await page.route('**/api/workspace/bootstrap', (route) =>
        route.fulfill({
          json: review,
          headers: { 'x-workspace-recovery': 'review-proof' },
        }),
      );
      await page.route('**/api/workspace/reset', (route) => {
        resets++;
        if (resets === 1) {
          return failure === 'http'
            ? route.fulfill({ status: 503, json: {} })
            : route.abort('failed');
        }
        return route.fulfill({ json: {} });
      });
      await page.goto(url);
      await page.getByLabel('OpenAI API key').fill('sk-test-only-key');
      await page.getByRole('button', { name: 'Open workspace' }).click();
      const reset = page.getByRole('button', { name: 'Reset workspace' });
      await reset.click();
      await browserExpect(page.getByRole('alert')).toContainText(
        'Workspace reset failed.',
      );
      await browserExpect(
        page.getByRole('button', { name: 'Reconcile and continue' }),
      ).toBeEnabled();
      await browserExpect(reset).toBeEnabled();
      await reset.click();
      await browserExpect(page.getByRole('alert')).toHaveCount(0);
      await browserExpect(page.locator('pre')).toHaveCount(0);
      await browserExpect(
        page.getByRole('button', { name: 'Open workspace' }),
      ).toBeEnabled();
      expect(resets).toBe(2);
    } finally {
      await page.close();
    }
  },
  20_000,
);
