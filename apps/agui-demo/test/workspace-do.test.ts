import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  WORKSPACE_RUN,
  WorkspaceRunSchema,
  workspaceRun,
} from '@maelstrom-co/agui-protocol';
import { Orchestrator } from '@maelstrom-co/client';
import {
  ChartRequestMessage,
  ChartRequestSchema,
  SessionId,
} from '@maelstrom-co/protocol';
import { chromium, expect as browserExpect } from '@playwright/test';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { createServer } from 'vite';
import { z } from 'zod';

import { GoalRunner } from '../src/browser/goal-runner';
import { bindWorkspaceActions } from '../src/browser/workspace-actions';
import { WorkspaceConnector } from '../src/browser/workspace-connector';
import { WorkspaceState } from '../src/browser/workspace-state';
import { WorkspaceExchangeSchema } from '../src/contracts';
import { RecordsSchema, type Records } from '../src/records';
import { tasksVessel } from '../src/vessels/definitions';

interface Bootstrap {
  needsReconciliation: boolean;
  bindingId: string;
  sessionId: string;
  threadId: string;
  records: Records;
  operations: { requestId: string; status: string; recordId?: string }[];
  storage: string;
}

let script: string;
beforeAll(async () => {
  const result = await Bun.build({
    entrypoints: [join(import.meta.dir, 'workspace-fixture.ts')],
    target: 'browser',
    conditions: ['@maelstrom-co/source'],
    external: ['cloudflare:workers', 'node:*'],
  });
  if (!result.success)
    throw new AggregateError(result.logs, 'Worker bundle failed');
  script = await result.outputs[0].text();
});

const cleanup: (() => Promise<void>)[] = [];
afterAll(async () => {
  for (const close of cleanup) await close();
});

async function fixture(voiceUpstream?: string) {
  const directory = await mkdtemp(join(tmpdir(), 'agui-workerd-'));
  let port: number | undefined;
  const start = () =>
    new Miniflare(
      convertV4MiniflareOptions({
        name: 'agui-fixture',
        host: '127.0.0.1',
        port,
        modules: true,
        script,
        compatibilityDate: '2026-07-22',
        compatibilityFlags: ['nodejs_compat'],
        bindings: voiceUpstream ? { VOICE_UPSTREAM: voiceUpstream } : undefined,
        durableObjects: {
          WORKSPACES: { className: 'WorkspaceFixture', useSQLite: true },
        },
        resourcePersistencePath: directory,
      }),
    );
  let mf = start();
  const address = await mf.ready;
  port = Number(address.port);
  cleanup.push(async () => {
    await mf.dispose();
    await rm(directory, { recursive: true, force: true });
  });
  const origin = address.origin;
  const cookies = new Map<string, string>();
  let binding = '';
  const request = async (
    path: string,
    body: unknown = {},
    headers: Record<string, string> = {},
  ) => {
    const response = await fetch(`${origin}${path}`, {
      method: 'POST',
      headers: {
        origin,
        'content-type': 'application/json',
        'x-workspace-binding': binding,
        'x-openai-key': 'fixture-key-must-not-persist',
        cookie: [...cookies]
          .map(([key, value]) => `${key}=${value}`)
          .join('; '),
        ...headers,
      },
      body: JSON.stringify(body),
    });
    for (const cookie of response.headers.getSetCookie()) {
      const [name, value] = cookie.split(';')[0].split('=');
      cookies.set(name, value);
    }
    return new Response(await response.text(), {
      status: response.status,
      headers: response.headers,
    });
  };
  return {
    request,
    async restart() {
      await mf.dispose();
      mf = start();
      await mf.ready;
    },
    async open(reconcile = false) {
      const response = await request('/api/workspace/bootstrap', { reconcile });
      expect(response.status).toBe(200);
      const result = (await response.json()) as Bootstrap;
      if (result.bindingId) binding = result.bindingId;
      return result;
    },
    async inspect(path = 'inspect') {
      const namespace = await mf.getDurableObjectNamespace('WORKSPACES');
      const stub = namespace.get(
        namespace.idFromName(`${origin}:${cookies.get('agui_local_route')}`),
      );
      const response = await stub.fetch(`${origin}/__fixture/${path}`);
      expect(response.status).toBe(200);
      if (path !== 'inspect') {
        await response.text();
        return undefined;
      }
      return z
        .object({
          alarm: z.number().nullable(),
          access: z.array(z.unknown()),
          bindings: z.array(z.unknown()),
          records: z.array(z.unknown()),
          plans: z.array(z.unknown()),
        })
        .parse(await response.json());
    },
    async run(
      bootstrap: Bootstrap,
      hooks: {
        beforeAck?: (input: unknown) => Promise<boolean>;
        beforeStop?: () => boolean;
        observe?: (
          path: string,
          body: unknown,
          response: Response,
        ) => void | Promise<void>;
        goal?: string;
      } = {},
    ) {
      const browserRequest = async (path: string, body: unknown) => {
        if (
          path === '/api/workspace/stop' &&
          hooks.beforeStop &&
          !hooks.beforeStop()
        )
          return new Response(null, { status: 204 });
        const response = await request(path, body);
        await hooks.observe?.(path, body, response);
        return response;
      };
      const connector = new WorkspaceConnector(async (input) => {
        const { forwardedProps } = WorkspaceRunSchema.parse(
          JSON.parse(input.frame).input,
        );
        if (
          forwardedProps.kind === 'applied' &&
          hooks.beforeAck &&
          !(await hooks.beforeAck(input))
        )
          throw new Error(
            'Fixture dropped acknowledgment before workerd received it.',
          );
        const response = await request('/api/workspace/exchange', input);
        if (!response.ok) throw new Error('Exchange rejected');
        return z.array(z.unknown()).parse(await response.json());
      });
      const orchestrator = new Orchestrator(connector, {
        sessionId: SessionId(bootstrap.sessionId),
        vessels: [tasksVessel],
      });
      const state = new WorkspaceState(
        bootstrap.records,
        connector,
        browserRequest,
      );
      const dispose = bindWorkspaceActions(
        orchestrator.commandProcessor,
        state,
      );
      try {
        await orchestrator.connect();
        return await new GoalRunner(
          bootstrap.threadId,
          browserRequest,
          connector,
          orchestrator,
        ).run(hooks.goal ?? 'Create a durable Task');
      } finally {
        dispose();
        state.dispose();
        await orchestrator.dispose();
      }
    },
    cookies,
  };
}

test('workerd voice exchange reaches the provider once and never forwards its key through redirects', async () => {
  const answer = {
    session: { id: 'live_workerd' },
    transport: { type: 'webrtc', sdp: 'v=0\r\no=answer' },
  };
  const requests: {
    path: string;
    authorization: string | null;
    cookie: string | null;
  }[] = [];
  const upstream = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      await request.text();
      requests.push({
        path,
        authorization: request.headers.get('authorization'),
        cookie: request.headers.get('cookie'),
      });
      if (path === '/redirect')
        return new Response(null, {
          status: 307,
          headers: { Location: new URL('/forbidden', request.url).href },
        });
      return Response.json(answer, { status: 201 });
    },
  });
  try {
    for (const path of ['accepted', 'redirect']) {
      requests.length = 0;
      const f = await fixture(new URL(path, upstream.url).href);
      await f.open();
      const response = await f.request('/api/workspace/voice', {
        session: {
          model: 'browser-model',
          delegation: {
            type: 'responses',
            responses: { model: 'browser-backend' },
          },
        },
        transport: { type: 'webrtc', sdp: 'v=0\r\no=offer' },
      });
      expect(response.status).toBe(path === 'accepted' ? 200 : 502);
      if (path === 'accepted') expect(await response.json()).toEqual(answer);
      else
        expect(await response.json()).toMatchObject({
          error: { code: 'VOICE_UNAVAILABLE' },
        });
      expect(requests).toEqual([
        {
          path: `/${path}`,
          authorization: 'Bearer fixture-key-must-not-persist',
          cookie: null,
        },
      ]);
      expect(JSON.stringify(await f.inspect())).not.toContain(
        'fixture-key-must-not-persist',
      );
    }
  } finally {
    upstream.stop(true);
  }
}, 30_000);

test('workerd cold review preserves a committed Task whose acknowledgment was never delivered', async () => {
  const f = await fixture();
  const first = await f.open();
  const stopAttempted = Promise.withResolvers<void>();
  let oldAck: unknown;
  let oldContinuation: unknown;
  let operation:
    | { input: unknown; status: number; output: unknown }
    | undefined;
  let preCut: Awaited<ReturnType<typeof f.inspect>>;
  let inspectionFailure: unknown;
  const outcome = await f.run(first, {
    beforeStop() {
      stopAttempted.resolve();
      return false;
    },
    async beforeAck(input) {
      oldAck = input;
      try {
        preCut = await f.inspect();
      } catch (error) {
        inspectionFailure = error;
      }
      return false;
    },
    async observe(path, body, response) {
      if (path === '/api/workspace/operations') {
        operation = {
          input: body,
          status: response.status,
          output: await response.clone().json(),
        };
      }
      if (
        path === '/api/goal' &&
        body &&
        typeof body === 'object' &&
        'parentRunId' in body &&
        body.parentRunId
      )
        oldContinuation = body;
    },
  });
  if (inspectionFailure)
    throw new Error('Pre-cut SQL inspection failed.', {
      cause: inspectionFailure,
    });
  const { requestId, record } = assertUnconfirmedReceipt(
    preCut,
    oldAck,
    operation,
  );
  expect(outcome.status).toBe('unknown');
  expect(oldContinuation).toBeDefined();
  await stopAttempted.promise;
  expect(
    (
      await f.request(
        '/api/workspace/records',
        {},
        { 'x-workspace-binding': first.bindingId },
      )
    ).status,
  ).toBe(200);
  const saved = await f.inspect();
  expect(saved?.plans).toEqual(preCut?.plans);
  expect(saved?.bindings).toContainEqual(
    expect.objectContaining({
      id: first.bindingId,
      session_id: first.sessionId,
      thread_id: first.threadId,
      retired_at: null,
    }),
  );
  await f.restart();
  const cold = await f.open();
  expect(cold.needsReconciliation).toBe(true);
  expect(cold.records.revision).toBe(1);
  expect(cold.records.tasks).toEqual([record]);
  expect(cold.operations).toEqual([
    expect.objectContaining({
      requestId,
      recordId: record.id,
      status: 'committed-unconfirmed',
    }),
  ]);
  expect(
    (await f.request('/api/workspace/operations', operation?.input)).status,
  ).toBe(409);
  await assertColdReviewInBrowser(f, requestId, record.id);
  const fresh = await f.open(true);
  expect(fresh.bindingId).not.toBe(first.bindingId);
  expect(fresh.sessionId).not.toBe(first.sessionId);
  expect(fresh.threadId).not.toBe(first.threadId);
  expect(fresh.records).toEqual(cold.records);
  expect((await f.inspect())?.plans).toEqual(saved?.plans);
  const next = await f.run(fresh, {
    goal: 'Create a second entry named Fresh Task',
    async beforeAck(input) {
      expect(input).not.toEqual(oldAck);
      const stale = { 'x-workspace-binding': first.bindingId };
      expect(
        (await f.request('/api/workspace/exchange', oldAck, stale)).status,
      ).toBe(409);
      expect(
        (await f.request('/api/goal', oldContinuation, stale)).status,
      ).toBe(409);
      return true;
    },
  });
  expect(next.status).toBe('completed');
  const final = await f.open();
  expect(final.records.revision).toBe(2);
  expect(final.records.tasks).toHaveLength(2);
  expect(final.records.tasks[0]).toEqual(record);
  expect(final.records.tasks[1]).toMatchObject({
    title: 'Fresh Task',
    version: 1,
  });
  expect((await f.inspect())?.plans).toHaveLength(2);
}, 30_000);

test('graceful stop retires the live binding without a workerd restart', async () => {
  const f = await fixture();
  const first = await f.open();
  expect((await f.request('/api/workspace/records')).status).toBe(200);
  expect((await f.request('/api/workspace/stop')).ok).toBe(true);
  expect((await f.request('/api/workspace/records')).status).toBe(409);
  expect((await f.inspect())?.bindings).toContainEqual(
    expect.objectContaining({
      id: first.bindingId,
      retired_at: expect.any(Number),
    }),
  );
});

function assertUnconfirmedReceipt(
  sql: { plans: unknown[]; records: unknown[] } | undefined,
  oldAck: unknown,
  operation: { input: unknown; status: number; output: unknown } | undefined,
) {
  const { requestId, index } = z
    .object({ requestId: z.string(), index: z.literal(0) })
    .parse(operation?.input);
  expect(operation?.status).toBe(200);
  const operationResult = z
    .object({ recordId: z.string(), records: RecordsSchema })
    .parse(operation?.output);
  const { frame, toolCallId } = WorkspaceExchangeSchema.parse(oldAck);
  const { forwardedProps } = WorkspaceRunSchema.parse(JSON.parse(frame).input);
  if (forwardedProps.kind !== 'applied')
    throw new Error('Expected the held application frame.');
  expect(forwardedProps.application).toMatchObject({
    status: 'applied',
    correlation: { requestId },
    actions: [{ action: 'addTask', succeeded: true }],
  });
  const row = z.object({ request_id: z.string(), payload: z.string() });
  expect(sql?.plans).toHaveLength(1);
  const planRow = row.parse(sql?.plans[0]);
  expect(planRow.request_id).toBe(requestId);
  const plan = JSON.parse(planRow.payload);
  expect(plan).toMatchObject({
    response: { requestId },
    settled: false,
    toolCallId,
    effect: { index },
    receipt: {
      recordId: operationResult.recordId,
      records: operationResult.records,
    },
  });
  expect(plan).not.toHaveProperty('accepted');
  const recordRow = z.object({ payload: z.string() }).parse(sql?.records[0]);
  const records = RecordsSchema.parse(JSON.parse(recordRow.payload));
  expect(records).toEqual(operationResult.records);
  expect(records.revision).toBe(1);
  expect(records.tasks).toEqual([
    expect.objectContaining({
      id: operationResult.recordId,
      title: 'Durable Task',
      version: 1,
    }),
  ]);
  return { requestId, record: records.tasks[0] };
}

async function assertColdReviewInBrowser(
  workspace: Awaited<ReturnType<typeof fixture>>,
  requestId: string,
  recordId: string,
) {
  const server = await createServer({
    configFile: join(import.meta.dir, '../vite.config.ts'),
    server: { port: 0, host: '127.0.0.1', hmr: false },
  });
  try {
    await server.listen();
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.route('**/api/workspace/bootstrap', async (route) => {
        const response = await workspace.request(
          '/api/workspace/bootstrap',
          route.request().postDataJSON(),
        );
        await route.fulfill({
          status: response.status,
          contentType: 'application/json',
          body: await response.text(),
        });
      });
      const unexpected: string[] = [];
      await page.route('**/api/**', (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/api/workspace/bootstrap') return route.fallback();
        unexpected.push(path);
        return route.abort();
      });
      const url = server.resolvedUrls?.local[0];
      if (!url) throw new Error('Vite did not expose the review page URL.');
      await page.goto(url);
      await page.getByLabel('OpenAI API key').fill('sk-test-only-key');
      await page.getByRole('button', { name: 'Open workspace' }).click();
      await browserExpect(
        page.getByRole('button', { name: 'Reconcile and continue' }),
      ).toBeVisible();
      const review = page.locator('details pre');
      for (const value of [
        'committed-unconfirmed',
        requestId,
        recordId,
        'Durable Task',
      ])
        await browserExpect(review).toContainText(value);
      await browserExpect(
        page.getByRole('textbox', { name: 'Workspace goal' }),
      ).toHaveCount(0);
      expect(unexpected).toEqual([]);
    } finally {
      await browser.close();
    }
  } finally {
    await server.close();
  }
}

test('workerd restart preserves records and receipts, requires reconciliation, and fences the old browser', async () => {
  const f = await fixture();
  const first = await f.open();
  expect(first.storage).toBe('durable');
  expect((await f.run(first)).status).toBe('completed');
  const saved = await f.inspect();
  expect(JSON.stringify(saved)).not.toContain('fixture-key-must-not-persist');
  expect(saved?.alarm).toBeGreaterThan(Date.now());
  expect(saved?.plans).toHaveLength(1);
  await f.restart();
  expect((await f.request('/api/workspace/records')).status).toBe(409);
  const review = await f.open();
  expect(review.needsReconciliation).toBe(true);
  expect(review.records.tasks).toHaveLength(1);
  expect(review.operations[0].status).toBe('confirmed');
  const next = await f.open(true);
  expect(next.bindingId).not.toBe(first.bindingId);
  expect(next.sessionId).not.toBe(first.sessionId);
  expect(next.threadId).not.toBe(first.threadId);
  expect(
    (
      await f.request(
        '/api/workspace/records',
        {},
        { 'x-workspace-binding': first.bindingId },
      )
    ).status,
  ).toBe(409);
  const duplicate = await f.request('/api/workspace/operations', {
    requestId: review.operations[0].requestId,
    index: 0,
  });
  expect(duplicate.status).toBe(200);
  expect(((await duplicate.json()) as { records: unknown }).records).toEqual(
    review.records,
  );
}, 30_000);

test('a routing cookie cannot authorize reads or reset, and reset deletes the durable ledger', async () => {
  const f = await fixture();
  const initial = await f.open();
  await f.run(initial);
  for (const path of ['/api/workspace/records', '/api/workspace/reset']) {
    const response = await f.request(
      path,
      {},
      { cookie: `agui_local_route=${f.cookies.get('agui_local_route')}` },
    );
    expect(response.status).toBe(401);
  }
  expect(
    (
      await f.request(
        '/api/workspace/records',
        {},
        { origin: 'http://localhost' },
      )
    ).status,
  ).toBe(403);
  const route = f.cookies.get('agui_local_route');
  const review = await f.request('/api/workspace/bootstrap');
  const proof = review.headers.get('x-workspace-recovery');
  if (!proof) throw new Error('Missing recovery proof for reviewed workspace');
  const retired = await f.request('/api/workspace/reset');
  expect(retired.status).toBe(409);
  expect(retired.headers.getSetCookie()).toEqual([]);
  await f.restart();
  expect(
    (
      await f.request(
        '/api/workspace/reset',
        {},
        {
          'x-workspace-recovery': proof,
          'x-workspace-binding': '',
        },
      )
    ).status,
  ).toBe(200);
  f.cookies.set('agui_local_route', route ?? '');
  await f.restart();
  const stored = await f.inspect();
  expect(stored).toEqual({
    alarm: null,
    access: [],
    bindings: [],
    records: [],
    plans: [],
  });
}, 30_000);

test('workerd rolls back a record if its receipt fails and never replays that unresolved plan', async () => {
  const f = await fixture();
  const first = await f.open();
  await f.inspect('fail-receipt');
  expect((await f.run(first)).status).toBe('unknown');
  await f.restart();
  const review = await f.open();
  expect(review.records.tasks).toEqual([]);
  expect(review.operations[0].status).toBe('issued-unconfirmed');
  await f.open(true);
  expect(
    (
      await f.request('/api/workspace/operations', {
        requestId: review.operations[0].requestId,
        index: 0,
      })
    ).status,
  ).toBe(409);
}, 30_000);

for (const completedBeforeRestart of [false, true]) {
  test(`the expiry alarm deletes the full ledger with expiry ${completedBeforeRestart ? 'completed' : 'scheduled'} before restart`, async () => {
    const f = await fixture();
    const first = await f.open();
    await f.run(first);
    await f.inspect('expire');
    if (completedBeforeRestart) await f.inspect('await-expiry');
    await f.restart();
    await f.inspect('await-expiry');
    expect(await f.inspect()).toEqual({
      alarm: null,
      access: [],
      bindings: [],
      records: [],
      plans: [],
    });
    expect((await f.request('/api/workspace/records')).status).toBe(401);
  }, 30_000);
}

test('a late workerd planner cannot publish into or stop a reconciled binding', async () => {
  const f = await fixture();
  const first = await f.open();
  const plan = (sessionId: string) => ({
    frame: JSON.stringify({
      type: WORKSPACE_RUN,
      input: workspaceRun(sessionId, {
        kind: 'plan',
        sequence: 1,
        revision: 0,
        message: ChartRequestMessage({
          sessionId: SessionId(sessionId),
          request: ChartRequestSchema.parse({
            type: 'chart_request',
            vessels: [],
            instances: [],
            layout: { type: 'tiling', tree: [], instances: [] },
            context: {
              updateReasons: [],
              chartDimensions: { rows: 12, columns: 12 },
              layoutMode: 'tiling',
            },
          }),
        }),
      }),
    }),
  });
  await f.inspect('hold');
  const old = f.request('/api/workspace/exchange', plan(first.sessionId));
  await f.inspect('entered');
  const fresh = await f.open(true);
  await f.inspect('release');
  expect((await old).status).toBe(409);
  expect(
    (await f.request('/api/workspace/exchange', plan(fresh.sessionId))).status,
  ).toBe(200);
  const stored = await f.inspect();
  expect(stored?.plans).toHaveLength(1);
  expect(JSON.stringify(stored?.plans)).toContain(fresh.bindingId);
  expect(JSON.stringify(stored?.plans)).not.toContain(first.bindingId);
}, 30_000);
