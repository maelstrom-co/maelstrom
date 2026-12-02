import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';

import { createEngine } from '@maelstrom-co/engine';
import { decodeClientEnvelope, isErr } from '@maelstrom-co/protocol';
import { expect, test } from '@playwright/test';
import { fakeText } from '@tanstack/ai/testing';

import { openAgentTransport } from '../src/server/agent-transport';
import { dispatchFrame } from '../src/server/dispatch';
import { installGoalVoiceWire, voiceAnswer } from './fixtures/goal-voice-wire';

let dev: ChildProcess | undefined;
let devOrigin: string;
const localNative = new URL('ws://127.0.0.1:3001');
const readyPrefix = 'SHOP_TEST_ORIGIN ';
test.use({ serviceWorkers: 'block' });
test.beforeAll(async () => {
  const server = spawn(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      `
        import { createServer } from 'vite';
        const vite = await createServer({ server: { host: '127.0.0.1', port: 0, open: false } });
        await vite.listen();
        const address = vite.httpServer?.address();
        if (!address || typeof address === 'string') throw new Error('Vite has no listening address.');
        console.log(${JSON.stringify(readyPrefix)} + 'http://127.0.0.1:' + address.port);
      `,
    ],
    {
      cwd: new URL('..', import.meta.url),
      env: {
        ...process.env,
        VITE_HOSTED: '0',
        VITE_WS_URL: localNative.origin,
        OPENAI_API_KEY: '',
        DEMO_LOCAL_SERVER_KEY: '0',
        VITE_VOICE_PROVIDER: 'live',
      },
      stdio: ['ignore', 'pipe', 'inherit'],
    },
  );
  dev = server;
  const lines = createInterface({ input: server.stdout });
  for await (const line of lines) {
    if (!line.startsWith(readyPrefix)) continue;
    devOrigin = new URL(line.slice(readyPrefix.length)).origin;
    break;
  }
  if (!devOrigin)
    throw new Error('The isolated Vite server did not report its origin.');
  server.stdout.resume();
  await expect
    .poll(
      async () => {
        try {
          return (await fetch(`${devOrigin}/shop`)).ok;
        } catch {
          return false;
        }
      },
      { timeout: 20_000 },
    )
    .toBe(true);
});
test.afterAll(async () => {
  if (dev && dev.exitCode === null && dev.signalCode === null) {
    const exited = once(dev, 'exit');
    dev.kill();
    await exited;
  }
});

for (const mode of ['local', 'hosted'] as const) {
  for (const source of ['text', 'voice', 'retired-voice'] as const) {
    test(`/shop ${mode} ${source} reaches only native ingress`, async ({
      page,
      context,
      baseURL,
    }) => {
      const token = `shop-${mode}-${source}-${crypto.randomUUID()}`;
      const message = 'The shop fixture answered this request.';
      const utterances: { text: string; source: string }[] = [];
      const foreign: string[] = [];
      const unexpected: string[] = [];
      const providerRequests: string[] = [];
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let notifyModel = () => {};
      const entered = new Promise<void>((resolve) => {
        notifyModel = resolve;
      });
      const model = fakeText();
      model.setResponses([
        async () => {
          notifyModel();
          await held;
          return { text: message };
        },
      ]);
      const engine = createEngine({
        retry: false,
        logger: { debug() {}, info() {}, warn() {}, error() {} },
        agent: { model, instructions: 'Answer the fixture request.' },
        planner: async () => {
          throw new Error('No planner call expected in ownership proof.');
        },
      });
      const address = mode === 'hosted' ? baseURL : devOrigin;
      if (!address)
        throw new Error('The ownership test needs a browser origin.');
      const pageUrl = new URL(address);
      const nativeOwner =
        mode === 'hosted'
          ? `${pageUrl.protocol === 'https:' ? 'wss:' : 'ws:'}//${pageUrl.host}`
          : localNative.origin;
      let hostedSession: string | undefined;
      let nativeSockets = 0;
      await context.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (url.pathname === '/api/goal') {
          foreign.push(url.pathname);
          return route.fulfill({ status: 409 });
        }
        if (url.href === 'https://api.openai.com/v1/live/sessions') {
          providerRequests.push(route.request().method());
          return route.fulfill({
            status: 201,
            headers: { 'access-control-allow-origin': '*' },
            json: voiceAnswer,
          });
        }
        if (url.origin === pageUrl.origin) return route.continue();
        unexpected.push(`${url.origin}${url.pathname}`);
        return route.abort();
      });
      await page.routeWebSocket('**/*', (socket) => {
        const url = new URL(socket.url());
        if (
          mode === 'local' &&
          url.protocol === 'ws:' &&
          url.host === pageUrl.host &&
          url.pathname === '/' &&
          url.searchParams.has('token') &&
          !url.searchParams.has('session')
        ) {
          socket.connectToServer();
          return;
        }
        const sessions = url.searchParams.getAll('session');
        const [session] = sessions;
        const validSession =
          mode === 'hosted'
            ? sessions.length === 1 &&
              Boolean(session) &&
              (hostedSession === undefined || session === hostedSession)
            : sessions.length === 0;
        if (
          url.origin !== nativeOwner ||
          url.pathname !== '/ws' ||
          !validSession
        ) {
          unexpected.push(`${url.origin}${url.pathname}`);
          return socket.close();
        }
        hostedSession ??= session;
        nativeSockets++;
        let helloReceived = false;
        let agent: ReturnType<typeof openAgentTransport> | undefined;
        socket.onClose(() => agent?.connection.close());
        socket.onMessage(async (raw) => {
          const result = await dispatchFrame(raw, {
            helloReceived,
            wasHelloed: false,
            getEngine: () => engine,
            engineUnavailableReason: '',
            handle: async (_engine, wire) => {
              const decoded = decodeClientEnvelope(wire);
              if (isErr(decoded) || decoded.value.type !== 'client.agent.input')
                return null;
              const { input, sessionId } = decoded.value;
              if (session !== undefined && sessionId !== session) {
                unexpected.push(
                  'Native input used a different hosted session.',
                );
                socket.close();
                return null;
              }
              if (input.type === 'utterance')
                utterances.push({
                  text: input.text,
                  source: input.source ?? '',
                });
              agent ??= openAgentTransport(engine, sessionId, (event) =>
                socket.send(event),
              );
              await agent.connection.send(input);
              return null;
            },
          });
          if (result.kind === 'hello') {
            if (session !== undefined && result.frame.sessionId !== session) {
              unexpected.push('Native hello used a different hosted session.');
              return socket.close();
            }
            helloReceived = true;
          }
          if (result.kind === 'reply') socket.send(result.wire);
          if (result.kind === 'close')
            socket.close({ code: result.code, reason: result.reason });
        });
      });
      await page.addInitScript(installGoalVoiceWire);
      try {
        await page.goto(`${address}/shop`);
        if (mode === 'hosted')
          await page
            .getByRole('button', { name: 'API key', exact: true })
            .click();
        await page
          .getByRole('textbox', { name: 'API key', exact: true })
          .fill('sk-fixture-not-a-real-key-123456789012345');
        await page.getByRole('button', { name: 'Save', exact: true }).click();
        const field = page.getByRole('combobox', { name: 'Ask the pet shop' });
        await expect(field).toBeEnabled();
        await page.waitForFunction(
          () => window.__goalVoiceWire.ready === 1,
          undefined,
          { timeout: 6000 },
        );
        if (source === 'text') {
          await page
            .getByRole('button', { name: 'Stop voice', exact: true })
            .click();
          await field.fill(token);
          await field.press('Enter');
        } else {
          await page.evaluate(
            (text) => window.__goalVoiceWire.emit(text, 'first'),
            token,
          );
        }
        await entered;
        if (source !== 'text') {
          await page.evaluate(
            (text) => window.__goalVoiceWire.emit(text, 'first'),
            token,
          );
          if (source === 'retired-voice') {
            await page
              .getByRole('button', { name: 'Stop voice', exact: true })
              .click();
            await page
              .getByRole('button', { name: 'Start voice', exact: true })
              .click();
            await page.waitForFunction(
              () => window.__goalVoiceWire.ready === 2,
            );
          }
        }
        await page.setViewportSize({ width: 1370, height: 880 });
        release();
        await expect(page.getByText(message, { exact: true })).toBeVisible();
        if (source === 'voice') {
          await expect
            .poll(async () => page.evaluate(() => window.__goalVoiceWire.calls))
            .toMatchObject([
              {
                generation: 1,
                id: 'first',
                output: expect.stringContaining(message),
              },
            ]);
        } else if (source === 'retired-voice') {
          expect(
            await page.evaluate(() => window.__goalVoiceWire.calls),
          ).toEqual([]);
        }
        expect(utterances).toEqual([
          { text: token, source: source === 'text' ? 'text' : 'voice' },
        ]);
        expect(foreign).toEqual([]);
        expect(unexpected).toEqual([]);
        expect(model.state.callCount).toBe(1);
        expect(
          providerRequests.filter((method) => method === 'POST'),
        ).toHaveLength(source === 'retired-voice' ? 2 : 1);
        expect(nativeSockets).toBeGreaterThan(0);
      } finally {
        release();
      }
    });
  }
}
