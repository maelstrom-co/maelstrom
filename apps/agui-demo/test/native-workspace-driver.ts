import { expect } from 'bun:test';

import { type EngineConnector, Orchestrator } from '@maelstrom-co/client';
import { type ClarifyingPlanner, createEngine } from '@maelstrom-co/engine';
import {
  AgentEventSchema,
  type AgentEvent,
  type AgentInput,
  type AgentUiAppliedInput,
  SessionId,
} from '@maelstrom-co/protocol';
import type { TextOptions } from '@tanstack/ai';
import type { fakeText } from '@tanstack/ai/testing';
import { z } from 'zod';

import { sendShopInput } from '../../demo/src/shop/send-shop-input';
import { nativeWorkspaceActions } from '../src/browser/native-workspace-actions';
import { bindWorkspaceActions } from '../src/browser/workspace-actions';
import { WorkspaceState } from '../src/browser/workspace-state';
import { RecordCommandSchema, RecordsSchema } from '../src/records';
import { LocalWorkspaceHost } from '../src/server/http-host';
import {
  nativeWorkspaceAuthority,
  nativeWorkspaceInstructions,
} from '../src/server/native-workspace-authority';
import { SqlWorkspaceRepository } from '../src/server/sql-workspace-repository';
import {
  comparisonChart,
  journalPlan,
  openLedger,
  seedLedger,
  vessels,
} from './workspace-test-ledger';

const origin = 'http://localhost:5173';
export const ackDeadline = 19_573;
export const create = {
  kind: 'journal.create',
  title: 'Trip notes',
  date: '2026-11-09',
} as const;
export const content = 'The train left at noon.';
export const utterance = `Create Trip notes for 2026-11-09, then append "${content}"`;
export const receipt = z.object({
  recordId: z.string(),
  version: z.number().int().positive(),
});
export const toolResult = z.object({
  status: z.enum(['applied', 'unknown', 'failed', 'needs_clarification']),
  changeId: z.string().optional(),
  question: z.string().optional(),
  applicationEvidence: receipt.optional(),
});
export const review = z.object({
  needsReconciliation: z.literal(true),
  records: RecordsSchema,
  operations: z.array(
    z.object({
      status: z.string(),
      requestId: z.string(),
      recordId: z.string().optional(),
    }),
  ),
});

export function screenCall(
  id: string,
  goal: string,
  expectedMutation: unknown,
) {
  return {
    id,
    name: 'change_screen',
    input: { goal, referents: { expectedMutation } },
  };
}

export function previousResult(request: TextOptions, callId: string) {
  const message = request.messages.find(
    (message) => message.role === 'tool' && message.toolCallId === callId,
  );
  if (!message || typeof message.content !== 'string')
    throw new Error('Expected the original model tool result.');
  return toolResult.parse(JSON.parse(message.content));
}

export const planner: ClarifyingPlanner = async ({ request }) => {
  const [reason] = request.context.updateReasons;
  if (reason?.type !== 'user_intent')
    throw new Error('Expected a planned goal.');
  const command = RecordCommandSchema.nullable().parse(
    reason.referents?.expectedMutation,
  );
  return journalPlan(
    request,
    command,
    reason.intent === 'Show my Journal',
    'entry',
  );
};

export function openWorkspace(path = ':memory:') {
  let ledger = openLedger(path);
  let host = new LocalWorkspaceHost(
    origin,
    {},
    new SqlWorkspaceRepository(ledger.driver, origin),
  );
  let cookie = '';
  let bindingId = '';
  let sessionId = SessionId();
  const seeded = seedLedger(ledger.driver);
  const [distractor] = seeded.journal;

  const request = (
    path: string,
    body: unknown = {},
    headers?: HeadersInit,
    signal?: AbortSignal,
  ) => {
    const merged = new Headers({
      origin,
      'content-type': 'application/json',
      'x-workspace-binding': bindingId,
      cookie,
    });
    new Headers(headers).forEach((value, name) => merged.set(name, value));
    return new Request(`${origin}${path}`, {
      method: 'POST',
      headers: merged,
      body: JSON.stringify(body),
      signal,
    });
  };
  const post = (
    path: string,
    body: unknown = {},
    headers?: HeadersInit,
    signal?: AbortSignal,
  ) => host.fetch(request(path, body, headers, signal));
  return {
    get db() {
      return ledger.db;
    },
    get driver() {
      return ledger.driver;
    },
    get storage() {
      return ledger.storage;
    },
    distractor,
    seeded,
    post,
    get bindingId() {
      return bindingId;
    },
    async open(reconcile = false) {
      const response = await post('/api/workspace/bootstrap', { reconcile });
      expect(response.ok).toBe(true);
      cookie = response.headers.getSetCookie()[0]?.split(';')[0] ?? cookie;
      const opened = z
        .object({
          needsReconciliation: z.literal(false),
          bindingId: z.string(),
          sessionId: z.string(),
          records: RecordsSchema,
        })
        .parse(await response.json());
      bindingId = opened.bindingId;
      sessionId = SessionId(opened.sessionId);
      return opened.records;
    },
    restart() {
      if (path !== ':memory:') {
        ledger.db.close();
        ledger = openLedger(path);
      }
      host = new LocalWorkspaceHost(
        origin,
        {},
        new SqlWorkspaceRepository(ledger.driver, origin),
      );
    },
    principal() {
      return host.authenticateNativeWorkspace(request('/native'));
    },
    get sessionId() {
      return sessionId;
    },
  };
}

export function native(
  workspace: ReturnType<typeof openWorkspace>,
  records: z.infer<typeof RecordsSchema>,
  model: ReturnType<typeof fakeText>,
  options: {
    beforeOperation?: () => Promise<Response | undefined>;
    holdAck?: boolean;
    planner?: ClarifyingPlanner;
    comparison?: boolean;
  } = {},
) {
  const user = workspace.principal();
  const { sessionId } = workspace;
  const engine = createEngine({
    planner: options.planner ?? planner,
    retry: false,
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    agent: {
      model,
      instructions: nativeWorkspaceInstructions,
      screenChangeAuthority: nativeWorkspaceAuthority(user),
    },
  });
  const inputs: AgentInput[] = [];
  const receivedInputs = new Set<AgentInput>();
  const events: AgentEvent[] = [];
  const clientEvents: AgentEvent[] = [];
  const outstanding = new Set<Promise<void>>();
  const operationStarted = Promise.withResolvers<void>();
  const acknowledged = Promise.withResolvers<AgentUiAppliedInput>();
  let expireAck: (() => void) | undefined;
  const connection = engine.openConnection({
    user,
    sessionId,
    acknowledgementTimeoutMs: ackDeadline,
    scheduleTimeout(callback, delay) {
      if (delay === ackDeadline) {
        expireAck = callback;
        return () => {
          expireAck = undefined;
        };
      }
      const timer = setTimeout(callback, delay);
      return () => clearTimeout(timer);
    },
  });
  let live = false;
  connection.subscribe((event) => events.push(event));
  function receive(input: AgentInput) {
    receivedInputs.add(input);
    return connection.send(input);
  }
  const connector: EngineConnector = {
    capabilities: { voice: false, streaming: true, stateful: true },
    async connect(id) {
      if (id !== sessionId || !user.isLive())
        throw new Error('Wrong native session.');
      live = true;
    },
    async disconnect() {
      live = false;
      connection.close();
    },
    async process() {
      throw new Error('Unexpected request/reply traffic.');
    },
    async addAssistantMessage() {
      throw new Error('Unexpected assistant injection.');
    },
    getHistory: () => connection.getHistory(),
    subscribe: () => () => {},
    onEvent: (handler) =>
      connection.subscribe((event) => {
        if (live) {
          const frame = AgentEventSchema.parse(structuredClone(event));
          clientEvents.push(frame);
          handler(frame);
        }
      }),
    async sendInput(input) {
      if (!live || !user.isLive()) throw new Error('Native session retired.');
      const frame = structuredClone(input);
      inputs.push(frame);
      if (frame.type === 'ui_applied') {
        acknowledged.resolve(frame);
        if (options.holdAck) return;
      }
      const sent = receive(frame);
      outstanding.add(sent);
      void sent.then(
        () => outstanding.delete(sent),
        () => {},
      );
    },
  };
  const orchestrator = new Orchestrator(connector, {
    sessionId,
    vessels,
    initialLayout: options.comparison ? comparisonChart : undefined,
    layoutMode: 'tiling',
  });
  const claims = nativeWorkspaceActions(orchestrator.commandProcessor);
  const operations: unknown[] = [];
  const operationResponses: number[] = [];
  const operationLinks: {
    input: unknown;
    received: boolean;
    status?: number;
  }[] = [];
  const state = new WorkspaceState(
    records,
    claims,
    async (path, operation, signal) => {
      operations.push(operation);
      const link: (typeof operationLinks)[number] = {
        input: operation,
        received: false,
      };
      operationLinks.push(link);
      operationStarted.resolve();
      let response = await options.beforeOperation?.();
      if (!response) {
        link.received = true;
        response = await workspace.post(path, operation, undefined, signal);
      }
      link.status = response.status;
      operationResponses.push(response.status);
      return response;
    },
  );
  const unbind = bindWorkspaceActions(orchestrator.commandProcessor, state);
  return {
    engine,
    connection,
    orchestrator,
    inputs,
    receivedInputs,
    events,
    clientEvents,
    state,
    operations,
    operationResponses,
    operationLinks,
    operationStarted: operationStarted.promise,
    acknowledged: acknowledged.promise,
    submit(source: 'text' | 'voice', text = utterance) {
      return sendShopInput(
        orchestrator.sendMessage.bind(orchestrator),
        text,
        source,
      ).result;
    },
    releaseAck(ack: AgentUiAppliedInput) {
      return connection.send(ack);
    },
    expireAck() {
      if (!expireAck) throw new Error('No acknowledgment to expire.');
      expireAck();
    },
    async close() {
      state.dispose();
      unbind();
      claims.dispose();
      connection.close();
      await orchestrator.dispose();
      await Promise.all(outstanding);
    },
    changes: () => events.filter((event) => event.type === 'ui_change'),
  };
}
