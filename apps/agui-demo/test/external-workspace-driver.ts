import { expect } from 'bun:test';

import type { RunAgentInput } from '@ag-ui/core';
import { RunAgentInputSchema } from '@ag-ui/core/schemas';
import {
  FrontendResultSchema,
  WorkspaceRunSchema,
} from '@maelstrom-co/agui-protocol';
import { Orchestrator } from '@maelstrom-co/client';
import { createEngine } from '@maelstrom-co/engine';
import { SessionId } from '@maelstrom-co/protocol';
import { z } from 'zod';

import { GoalRunner, type WorkspaceRequest } from '../src/browser/goal-runner';
import { bindWorkspaceActions } from '../src/browser/workspace-actions';
import { WorkspaceConnector } from '../src/browser/workspace-connector';
import { WorkspaceState } from '../src/browser/workspace-state';
import { RecordsSchema } from '../src/records';
import { fixedGoalHost } from '../src/server/external-goal-host';
import { LocalWorkspaceHost } from '../src/server/http-host';
import { SqlWorkspaceRepository } from '../src/server/sql-workspace-repository';
import {
  type HostScenario,
  independentHost,
  journalWorkload,
} from './independent-host';
import {
  comparisonChart,
  journalPlan,
  openLedger,
  seedLedger,
  vessels,
} from './workspace-test-ledger';

const origin = 'http://localhost:5173';
export const upstream = 'https://independent.invalid/run';
const serviceCredential = 'fixture-service-credential';
const visitorKey = 'fixture-visitor-key';
const bootstrap = z.object({
  bindingId: z.string(),
  sessionId: z.string(),
  threadId: z.string(),
  records: RecordsSchema,
});

export async function fixture(
  scenario: HostScenario,
  options: {
    tamper?: (input: RunAgentInput) => void;
    substituteAutomaticRequest?: boolean;
    comparison?: boolean;
    dropAckBeforeDelivery?: boolean;
  } = {},
) {
  const { db, driver, storage } = openLedger();
  const seeded = seedLedger(driver);
  const agent = independentHost(scenario, serviceCredential);
  const listener = options.comparison
    ? Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch: (request) =>
          new URL(request.url).pathname === '/run'
            ? agent.post(request)
            : new Response(null, { status: 404 }),
      })
    : undefined;
  const links: {
    kind: string;
    id?: string;
    index?: number;
    completed: boolean | undefined;
    delivered: boolean;
    responded: boolean;
  }[] = [];
  const planned: string[] = [];
  function stream(link: (typeof links)[number], response: Response) {
    link.responded = true;
    if (!options.comparison || !response.body) return response;
    return new Response(
      response.body.pipeThrough(
        new TransformStream({
          flush() {
            link.completed = response.ok;
          },
        }),
      ),
      { headers: response.headers, status: response.status },
    );
  }
  const host = new LocalWorkspaceHost(
    origin,
    {
      goalHost: fixedGoalHost(
        upstream,
        serviceCredential,
        Object.assign(
          async (input: RequestInfo | URL, init?: RequestInit) => {
            expect(init?.redirect).toBe('error');
            expect(String(input)).toBe(upstream);
            const entry = {
              kind: 'foreign',
              id: RunAgentInputSchema.parse(JSON.parse(String(init?.body)))
                .runId,
              delivered: false,
              responded: false,
              completed: false,
            };
            links.push(entry);
            return stream(
              entry,
              await (listener
                ? fetch(new URL('/run', listener.url), init)
                : agent.post(new Request(input, init))),
            );
          },
          { preconnect: fetch.preconnect },
        ),
      ),
      engine: (key) => {
        expect(key).toBe(visitorKey);
        return createEngine({
          retry: false,
          logger: { debug() {}, info() {}, warn() {}, error() {} },
          planner: async ({ request }) => {
            const goal = request.context.updateReasons.find(
              (reason) => reason.type === 'user_intent',
            );
            const append = goal?.intent.match(
              /^Append 旅 to (.+) at version (\d+)$/,
            );
            const view = goal?.intent.startsWith('Show');
            planned.push(goal?.id ?? 'automatic');
            return journalPlan(
              request,
              view
                ? null
                : append
                  ? {
                      kind: 'journal.append',
                      target: { id: append[1], version: Number(append[2]) },
                      text: journalWorkload.text,
                    }
                  : {
                      ...journalWorkload.create,
                      title:
                        scenario === 'refused'
                          ? 'Wrong title'
                          : journalWorkload.create.title,
                    },
              Boolean(view),
            );
          },
        });
      },
    },
    new SqlWorkspaceRepository(driver, origin),
  );
  let cookie = '';
  let binding = '';
  const submitted: RunAgentInput[] = [];
  const operations: unknown[] = [];
  const exchangeKinds: string[] = [];
  const post = async (
    path: string,
    body: unknown,
    signal?: AbortSignal,
    bindingId = binding,
    onReceive?: () => void,
  ) => {
    const request = new Request(`${origin}${path}`, {
      method: 'POST',
      headers: {
        origin,
        'content-type': 'application/json',
        'x-workspace-binding': bindingId,
        cookie,
        'x-openai-key': visitorKey,
      },
      signal,
      body: JSON.stringify(body),
    });
    onReceive?.();
    const response = await host.fetch(request);
    cookie = response.headers.getSetCookie()[0]?.split(';')[0] ?? cookie;
    return response;
  };
  const data = bootstrap.parse(
    await (await post('/api/workspace/bootstrap', {})).json(),
  );
  binding = data.bindingId;
  const request: WorkspaceRequest = async (path, body, signal) => {
    if (path === '/api/goal') {
      const input = RunAgentInputSchema.parse(body);
      submitted.push(structuredClone(input));
      if (input.parentRunId) options.tamper?.(input);
      const entry = {
        kind: 'goal',
        id: input.runId,
        delivered: false,
        responded: false,
        completed: false,
      };
      links.push(entry);
      return stream(
        entry,
        await post(path, input, signal, binding, () => {
          entry.delivered = true;
        }),
      );
    }
    if (path === '/api/workspace/operations') operations.push(body);
    const operation = body as { requestId?: string; index?: number };
    const entry: (typeof links)[number] = {
      kind:
        path === '/api/workspace/operations'
          ? 'operation'
          : path.slice(path.lastIndexOf('/') + 1),
      id: operation.requestId,
      index: operation.index,
      delivered: false,
      responded: false,
      completed: undefined,
    };
    links.push(entry);
    try {
      const response = await post(path, body, signal, binding, () => {
        entry.delivered = true;
      });
      entry.responded = true;
      entry.completed = response.ok;
      return response;
    } catch (error) {
      entry.completed = false;
      throw error;
    }
  };
  const connector = new WorkspaceConnector(async (message, signal) => {
    const frame = JSON.parse(message.frame);
    const input = WorkspaceRunSchema.parse(frame.input);
    const { forwardedProps } = input;
    exchangeKinds.push(forwardedProps.kind);
    const entry = {
      kind: forwardedProps.kind,
      id:
        forwardedProps.kind === 'plan'
          ? forwardedProps.message.id
          : forwardedProps.application.correlation.requestId,
      delivered: false,
      responded: false,
      completed: false,
    };
    links.push(entry);
    if (options.dropAckBeforeDelivery && forwardedProps.kind === 'applied')
      throw new Error('Application acknowledgment was never delivered.');
    const exchange =
      options.substituteAutomaticRequest && forwardedProps.kind === 'plan'
        ? {
            ...message,
            frame: JSON.stringify({
              ...frame,
              input: {
                ...input,
                forwardedProps: {
                  ...forwardedProps,
                  message: {
                    ...forwardedProps.message,
                    request: {
                      ...forwardedProps.message.request,
                      context: {
                        ...forwardedProps.message.request.context,
                        updateReasons: [
                          {
                            type: 'chart_resize',
                            previous: { rows: 6, columns: 5 },
                            current: { rows: 6, columns: 6 },
                          },
                        ],
                      },
                    },
                  },
                },
              },
            }),
          }
        : message;
    const response = await post(
      '/api/workspace/exchange',
      exchange,
      signal,
      binding,
      () => {
        entry.delivered = true;
      },
    );
    entry.responded = true;
    if (
      (scenario === 'unknown' || scenario === 'retry-unknown') &&
      forwardedProps.kind === 'applied'
    )
      throw new Error('Lost application acknowledgment response.');
    if (!response.ok) throw new Error('Application exchange stopped.');
    const events = z.array(z.unknown()).parse(await response.json());
    entry.completed = true;
    return events;
  });
  const orchestrator = new Orchestrator(connector, {
    sessionId: SessionId(data.sessionId),
    vessels,
    initialLayout: options.comparison ? comparisonChart : undefined,
  });
  const state = new WorkspaceState(data.records, connector, request);
  const unbind = bindWorkspaceActions(orchestrator.commandProcessor, state);
  const runner = new GoalRunner(
    data.threadId,
    request,
    connector,
    orchestrator,
  );
  await orchestrator.connect();
  return {
    runner,
    data,
    agent,
    seeded,
    storage,
    submitted,
    operations,
    exchangeKinds,
    get links() {
      return links.map((link) =>
        link.kind === 'foreign'
          ? {
              ...link,
              delivered: agent.arrivals.some(({ runId }) => runId === link.id),
            }
          : { ...link },
      );
    },
    planned,
    orchestrator,
    post,
    async close() {
      agent.release();
      await runner.stop(false);
      state.dispose();
      unbind();
      await orchestrator.dispose();
      db.close();
      await listener?.stop(true);
    },
  };
}

export function lastResult(input: RunAgentInput) {
  const message = input.messages.at(-1);
  if (message?.role !== 'tool' || typeof message.content !== 'string')
    throw new Error('Expected a standard tool message.');
  return FrontendResultSchema.parse(JSON.parse(message.content));
}
