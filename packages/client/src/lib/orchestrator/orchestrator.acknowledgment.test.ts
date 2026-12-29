import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';

import {
  AGENT_WIRE_VERSION,
  type AgentFinishedEvent,
  type ChartRequestMessage,
  err,
  InstanceId,
  type MaelstromResponse,
  MessageId,
  ok,
  RunId,
  tilingLeafToken,
} from '@maelstrom-co/protocol';
import FakeTimers from '@sinonjs/fake-timers';

import { flushMicrotasks } from '../../../test-utils/async-utils.js';
import { createMockConnector } from '../../../test-utils/connector-mocks.js';
import {
  createMockEmptyResponse,
  createMockResponse,
  createMockResponseVessel,
} from '../../../test-utils/mocks.js';
import type { ActionResult } from '../command-processor/action-result.js';
import type { ApplicationSettlement } from '../connection-manager/application-settlement.js';
import {
  applicationFenceError,
  coalescedFlushError,
  WireEngineError,
} from '../connection-manager/connector.types.js';
import { Orchestrator } from './orchestrator.js';
import type { OrchestratorOptions } from './orchestrator.types.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

describe('client-owned application acknowledgment', () => {
  let clock: ReturnType<typeof FakeTimers.install>;
  const clients: Orchestrator[] = [];
  beforeEach(() => {
    clock = FakeTimers.install();
  });
  afterEach(async () => {
    for (const client of clients.splice(0)) await client.dispose();
    clock.uninstall();
  });

  async function setup(activeTimeoutMs = 10_000) {
    const acknowledgment = deferred<void>();
    const sent: ChartRequestMessage[] = [];
    const responses: ReturnType<typeof deferred<MaelstromResponse>>[] = [];
    let signal: AbortSignal | undefined;
    const connector = createMockConnector({
      process: mock((request: ChartRequestMessage) => {
        sent.push(request);
        const response = deferred<MaelstromResponse>();
        responses.push(response);
        return response.promise;
      }),
    });
    Object.assign(connector, {
      applicationSettled: mock(
        (_value: ApplicationSettlement, cancellation?: AbortSignal) => {
          signal = cancellation;
          return acknowledgment.promise;
        },
      ),
    });
    const client = new Orchestrator(connector, {
      vessels: [createMockResponseVessel()],
      applicationAcknowledgmentTimeoutMs: 100,
      intentQueue: { activeTimeoutMs, maxWaitMs: 10_000 },
    });
    clients.push(client);
    await client.connect();
    return {
      client,
      connector,
      acknowledgment,
      sent,
      responses,
      signal: () => signal,
    };
  }

  for (const ingress of ['queued', 'immediate', 'flush', 'timer'] as const) {
    it(`bounds ${ingress} acknowledgment without replaying an executed Action`, async () => {
      const h = await setup();
      const write = mock(() => ok(undefined));
      h.client.commandProcessor.registerRunner(InstanceId('active'), {
        show: write,
      });
      h.client.chartManager.setDimensions({ columns: 10, rows: 6 });
      const ticket =
        ingress === 'queued' ? h.client.enqueueIntent('write') : undefined;
      const immediate =
        ingress === 'immediate' ? h.client.processIntent('write') : undefined;
      const flush = ingress === 'flush' ? h.client.flushUpdates() : undefined;
      if (ingress === 'timer') await clock.tickAsync(350);
      else await flushMicrotasks();
      const response = createMockResponse(h.sent[0].id, 'active', 'show');
      h.responses[0].resolve(response);
      await flushMicrotasks();
      if (immediate) expect(await immediate).toBe(response);
      expect(write).toHaveBeenCalledTimes(1);
      expect(h.signal()?.aborted).toBe(false);
      const later = h.client.enqueueIntent('dependent write');
      h.client.chartManager.setDimensions({ columns: 11, rows: 6 });
      const bufferedFlush = h.client.flushUpdates();
      await clock.tickAsync(99);
      expect(h.signal()?.aborted).toBe(false);
      await clock.tickAsync(1);
      expect(h.signal()?.aborted).toBe(true);
      if (ticket) expect((await ticket.result).status).toBe('unknown');
      expect(await bufferedFlush).toBeNull();
      if (flush) expect(await flush).toBeNull();
      expect(h.client.intentScheduler.store.state.phase).toBe('idle');
      await expect(h.client.processIntent('retry')).rejects.toThrow(
        /acknowledgment/i,
      );
      expect(await h.client.flushUpdates()).toBeNull();
      h.acknowledgment.resolve();
      await clock.tickAsync(500);
      expect(h.sent).toHaveLength(1);
      expect(write).toHaveBeenCalledTimes(1);
      expect(later.store.state.status).toBe('queued');
      h.client.setConnector(h.connector);
      await expect(h.client.processIntent('same binding')).rejects.toThrow(
        /acknowledgment/i,
      );
      await clock.tickAsync(10_000);
      expect(await later.result).toEqual({
        status: 'not_submitted',
        reason: 'queue_expired',
      });
      expect(h.sent).toHaveLength(1);
    });
  }

  it('does not plan a resize when the Chart returns to its last usable size', async () => {
    const h = await setup();
    const dimensions = h.client.chartManager.getDimensions();
    h.client.chartManager.setDimensions({ ...dimensions, columns: 0 });
    h.client.chartManager.setDimensions(dimensions);
    await clock.tickAsync(350);
    expect(h.sent).toEqual([]);
  });

  it('holds a genuine resize if debounce elapses during a zero-cell measurement', async () => {
    const h = await setup();
    const previous = h.client.chartManager.getDimensions();
    const current = { columns: 10, rows: 6 };
    h.client.chartManager.setDimensions(current);
    h.client.chartManager.setDimensions({ ...current, columns: 0 });
    await clock.tickAsync(350);
    expect(h.sent).toHaveLength(0);
    h.client.chartManager.setDimensions(current);
    await flushMicrotasks();
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0].request.context).toMatchObject({
      chartDimensions: current,
      updateReasons: [{ type: 'chart_resize', previous, current }],
    });
    h.responses[0].resolve(createMockEmptyResponse(h.sent[0].id));
    h.acknowledgment.resolve();
    await clock.tickAsync(1000);
    expect(h.sent).toHaveLength(1);
  });

  for (const retirement of ['replace', 'dispose'] as const) {
    it(`cancels a non-cooperating callback on ${retirement} and ignores its late rejection`, async () => {
      const h = await setup();
      const first = h.client.enqueueIntent('first');
      await flushMicrotasks();
      h.responses[0].resolve(createMockEmptyResponse(h.sent[0].id));
      await flushMicrotasks();
      const replacementResponse = deferred<MaelstromResponse>();
      const replacementProcess = mock(
        (_request: ChartRequestMessage) => replacementResponse.promise,
      );
      const replacement = createMockConnector({
        process: replacementProcess,
      });
      if (retirement === 'replace') h.client.setConnector(replacement);
      else await h.client.dispose();
      expect(h.signal()?.aborted).toBe(true);
      expect((await first.result).status).toBe('unknown');
      await flushMicrotasks();
      expect(h.client.intentScheduler.store.state.phase).toBe('idle');
      if (retirement === 'replace') {
        await h.client.connect();
        const second = h.client.enqueueIntent('new binding');
        await flushMicrotasks();
        h.acknowledgment.reject(new Error('late retired failure'));
        await flushMicrotasks();
        expect(second.store.state.status).toBe('processing');
        expect(replacement.process).toHaveBeenCalledTimes(1);
        replacementResponse.resolve(
          createMockEmptyResponse(replacementProcess.mock.calls[0][0].id),
        );
        expect((await second.result).status).toBe('applied');
      } else {
        h.acknowledgment.reject(new Error('late disposed failure'));
        await flushMicrotasks();
        expect(clock.countTimers()).toBe(0);
      }
    });
  }

  it('retires a hook that rejects with an uninspectable value before the deadline', async () => {
    const h = await setup();
    const ticket = h.client.enqueueIntent('first');
    const settled = mock(() => {});
    void ticket.result.then(settled);
    await flushMicrotasks();
    h.responses[0].resolve(createMockEmptyResponse(h.sent[0].id));
    await flushMicrotasks();
    const hostile = new Proxy(Object.create(null), {
      getPrototypeOf() {
        throw new Error('inspection trap');
      },
    });
    h.acknowledgment.reject(hostile);
    await flushMicrotasks();
    expect(settled).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'unknown', error: expect.any(Error) }),
    );
    expect(h.signal()?.aborted).toBe(true);
    await expect(h.client.processIntent('dependent')).rejects.toThrow();
    expect(h.sent).toHaveLength(1);
  });

  it('keeps a rejected acknowledgment terminal until a new connector is installed', async () => {
    const h = await setup();
    const first = h.client.enqueueIntent('first');
    await flushMicrotasks();
    h.responses[0].resolve(createMockEmptyResponse(h.sent[0].id));
    await flushMicrotasks();
    h.acknowledgment.reject(new Error('acknowledgment lost'));
    expect((await first.result).status).toBe('unknown');
    await flushMicrotasks();
    expect(h.signal()?.aborted).toBe(true);
    await expect(h.client.processIntent('retry')).rejects.toThrow(
      'acknowledgment lost',
    );
    h.client.setConnector(
      createMockConnector({
        process: mock(async ({ id }: ChartRequestMessage) =>
          createMockEmptyResponse(id),
        ),
      }),
    );
    await h.client.connect();
    expect((await h.client.enqueueIntent('fresh request').result).status).toBe(
      'applied',
    );
    expect(h.sent).toHaveLength(1);
  });

  it('does not give a reused send refusal to the next queued request', async () => {
    let original: WireEngineError | undefined;
    const process = mock(async ({ id }: ChartRequestMessage) => {
      original ??= new WireEngineError('refused', 'busy', {
        type: 'refused',
        version: AGENT_WIRE_VERSION,
        inputId: id,
        error: 'refused',
        code: 'busy',
        continuation: 'safe',
      });
      throw original;
    });
    const client = new Orchestrator(createMockConnector({ process }));
    clients.push(client);
    await client.connect();
    const first = client.enqueueIntent('first request');
    const second = client.enqueueIntent('different request');
    const owned = await first.result;
    if (!original) throw new Error('Missing connector refusal');
    expect(owned).toEqual({
      status: 'failed',
      error: original,
      agentOutcome: original.agentOutcome,
    });
    const foreign = await second.result;
    expect(foreign).toMatchObject({ status: 'unknown' });
    if (foreign.status !== 'unknown') throw new Error('Expected uncertainty');
    expect(foreign.error).toBe(original);
    expect(foreign).not.toHaveProperty('agentOutcome');
    expect(process).toHaveBeenCalledTimes(2);
    expect(process.mock.calls[0][0].id).not.toBe(process.mock.calls[1][0].id);
  });

  it.each([
    'foreign refusal',
    'foreign finished',
    'finished without input',
    'owned finished',
  ] as const)(
    'only publishes acknowledgment evidence owned by the queued input: %s',
    async (kind) => {
      const h = await setup();
      const ticket = h.client.enqueueIntent('current request');
      await flushMicrotasks();
      const requestId = h.sent[0].id;
      const foreign = MessageId('previous-input');
      const finished: AgentFinishedEvent = {
        type: 'finished',
        version: AGENT_WIRE_VERSION,
        runId: RunId('diagnostic-run'),
        ok: false,
        reason: 'error',
        metrics: {
          turns: 0,
          toolCalls: { requested: 0, admitted: 0 },
          elapsedMs: 0,
          inputTokens: 0,
          outputTokens: 0,
        },
        ...(kind === 'finished without input'
          ? {}
          : {
              uiSettlement: {
                inputId: kind === 'owned finished' ? requestId : foreign,
                application: { status: 'not_dispatched' as const },
                goals: [],
                continuation: 'fenced' as const,
              },
            }),
      };
      const original = new WireEngineError(
        'unconfirmed',
        'opaque',
        kind === 'foreign refusal'
          ? {
              type: 'refused',
              version: AGENT_WIRE_VERSION,
              inputId: foreign,
              error: 'refused',
              code: 'opaque',
              continuation: 'fenced',
            }
          : finished,
      );
      h.responses[0].resolve(createMockEmptyResponse(requestId));
      await flushMicrotasks();
      h.acknowledgment.reject(original);
      const result = await ticket.result;
      expect(result.status).toBe('unknown');
      if (result.status !== 'unknown') throw new Error('Expected uncertainty');
      expect(result.error).toBe(original);
      if (kind === 'owned finished') expect(result.agentOutcome).toBe(finished);
      else expect(result).not.toHaveProperty('agentOutcome');
      expect(h.sent).toHaveLength(1);
    },
  );

  it('returns null to initiating and coalesced flushes when acknowledgment rejects', async () => {
    const h = await setup();
    const write = mock(() => ok(undefined));
    h.client.commandProcessor.registerRunner(InstanceId('active'), {
      show: write,
    });
    h.client.chartManager.setDimensions({ columns: 10, rows: 6 });
    const first = h.client.flushUpdates();
    await flushMicrotasks();
    h.responses[0].resolve(createMockResponse(h.sent[0].id, 'active', 'show'));
    await flushMicrotasks();
    h.client.chartManager.setDimensions({ columns: 11, rows: 6 });
    const coalesced = h.client.flushUpdates();
    h.acknowledgment.reject(new Error('acknowledgment lost'));
    expect(await first).toBeNull();
    expect(await coalesced).toBeNull();
    expect(await h.client.flushUpdates()).toBeNull();
    await clock.tickAsync(500);
    expect(h.sent).toHaveLength(1);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('holds an expired ticket lock until acknowledgment without settling the next resize', async () => {
    const h = await setup(25);
    const first = h.client.enqueueIntent('expires while acknowledging');
    await flushMicrotasks();
    h.responses[0].resolve(createMockEmptyResponse(h.sent[0].id));
    await clock.tickAsync(25);
    expect((await first.result).status).toBe('unknown');
    h.client.chartManager.setDimensions({ columns: 10, rows: 6 });
    const settled = mock((_response: MaelstromResponse | null) => {});
    void h.client.flushUpdates().then(settled);
    await flushMicrotasks();
    expect(h.sent).toHaveLength(1);
    h.acknowledgment.resolve();
    await flushMicrotasks();
    expect(settled).not.toHaveBeenCalled();
    expect(h.sent).toHaveLength(2);
    expect(h.sent[1].request.context.updateReasons[0]).toMatchObject({
      type: 'chart_resize',
      current: { columns: 10, rows: 6 },
    });
    const next = createMockEmptyResponse(h.sent[1].id);
    h.responses[1].resolve(next);
    await flushMicrotasks();
    expect(settled.mock.calls).toEqual([[next]]);
  });

  it.each(['confirm', 'reject', 'timeout', 'replace'] as const)(
    'settles only the immediate response’s pre-delivery flush group on %s',
    async (mode) => {
      const h = await setup();
      const immediate = h.client.processIntent('immediate');
      await flushMicrotasks();
      h.client.chartManager.setDimensions({ columns: 10, rows: 6 });
      const joined = mock((_response: MaelstromResponse | null) => {});
      void h.client.flushUpdates().then(joined);
      const response = createMockEmptyResponse(h.sent[0].id);
      h.responses[0].resolve(response);
      expect(await immediate).toBe(response);
      await flushMicrotasks();
      expect(joined).not.toHaveBeenCalled();
      const later = mock((_response: MaelstromResponse | null) => {});
      void h.client.flushUpdates().then(later);
      if (mode === 'confirm') h.acknowledgment.resolve();
      if (mode === 'reject') h.acknowledgment.reject(new Error('Rejected'));
      if (mode === 'timeout') await clock.tickAsync(100);
      if (mode === 'replace') h.client.setConnector(createMockConnector());
      await flushMicrotasks();
      expect(joined.mock.calls).toEqual([
        [mode === 'confirm' ? response : null],
      ]);
      if (mode === 'confirm') {
        expect(later).not.toHaveBeenCalled();
        const next = createMockEmptyResponse(h.sent[1].id);
        h.responses[1].resolve(next);
        await flushMicrotasks();
        expect(later.mock.calls).toEqual([[next]]);
      } else expect(later.mock.calls).toEqual([[null]]);
    },
  );

  it('keeps a partial write unknown and fences dependent admission even when acknowledged', async () => {
    const h = await setup();
    const failure = new Error('Action wrote before failing');
    const write = mock(() => err(failure));
    h.client.commandProcessor.registerRunner(InstanceId('active'), {
      show: write,
    });
    const ticket = h.client.enqueueIntent('partially applied');
    await flushMicrotasks();
    h.responses[0].resolve(createMockResponse(h.sent[0].id, 'active', 'show'));
    await flushMicrotasks();
    h.acknowledgment.resolve();
    const outcome = await ticket.result;
    expect(outcome).toEqual({ status: 'unknown', error: failure });
    await flushMicrotasks();
    const dependent = mock();
    void h.client.processIntent('dependent').catch(dependent);
    await flushMicrotasks();
    expect(h.sent).toHaveLength(1);
    expect(dependent).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledTimes(1);
    h.client.setConnector(
      createMockConnector({
        process: mock(async (request: ChartRequestMessage) =>
          createMockEmptyResponse(request.id),
        ),
      }),
    );
    await h.client.connect();
    expect(
      (await h.client.enqueueIntent('explicit new turn').result).status,
    ).toBe('applied');
  });

  it('completes both flushes when capturing the applied Chart throws', async () => {
    const h = await setup();
    const action = deferred<ActionResult>();
    const write = mock(() => action.promise);
    h.client.commandProcessor.registerRunner(InstanceId('active'), {
      show: write,
    });
    h.client.chartManager.setDimensions({ columns: 10, rows: 6 });
    const first = h.client.flushUpdates();
    await flushMicrotasks();
    h.responses[0].resolve(createMockResponse(h.sent[0].id, 'active', 'show'));
    await flushMicrotasks();
    h.client.chartManager.setDimensions({ columns: 11, rows: 6 });
    const coalescedResult = mock((_value: MaelstromResponse | null) => {});
    void h.client.flushUpdates().then(coalescedResult);
    h.client.getStructuralSnapshot = () => {
      throw new Error('capture failed');
    };
    action.resolve(ok(undefined));
    expect(await first).toBeNull();
    await flushMicrotasks();
    expect(coalescedResult.mock.calls).toEqual([[null]]);
    expect(h.sent).toHaveLength(1);
    expect(write).toHaveBeenCalledTimes(1);
    expect(h.signal()).toBeUndefined();
  });

  it('returns the response for an acknowledged Layout refusal', async () => {
    const h = await setup();
    h.client.chartManager.setDimensions({ columns: 10, rows: 6 });
    const first = h.client.flushUpdates();
    await flushMicrotasks();
    const original = createMockResponse(h.sent[0].id, 'active', 'show');
    if (original.layout.type !== 'tiling') throw new Error('Expected tiling');
    const response: MaelstromResponse = {
      ...original,
      layout: {
        ...original.layout,
        tree: [
          'V',
          tilingLeafToken(InstanceId('active')),
          tilingLeafToken(InstanceId('active')),
        ],
      },
    };
    h.responses[0].resolve(response);
    await flushMicrotasks();
    h.acknowledgment.resolve();
    expect(await first).toBe(response);
    expect(h.signal()?.aborted).toBe(false);
  });

  for (const value of [0, -1, Number.NaN, Infinity, 2 ** 31, '100', null]) {
    it(`rejects invalid acknowledgment bound ${String(value)} before connecting`, () => {
      const connector = createMockConnector();
      expect(
        () =>
          new Orchestrator(connector, {
            applicationAcknowledgmentTimeoutMs: value,
          } as OrchestratorOptions),
      ).toThrow(/applicationAcknowledgmentTimeoutMs/);
      expect(connector.connect).not.toHaveBeenCalled();
    });
  }

  it('starts the bound after Action settlement and clears it after successful acknowledgment', async () => {
    const h = await setup();
    const action = deferred<ActionResult>();
    h.client.commandProcessor.registerRunner(InstanceId('active'), {
      show: () => action.promise,
    });
    const first = h.client.enqueueIntent('slow Action');
    await flushMicrotasks();
    h.responses[0].resolve(createMockResponse(h.sent[0].id, 'active', 'show'));
    await clock.tickAsync(200);
    expect(h.signal()).toBeUndefined();
    expect(first.store.state.status).toBe('processing');
    action.resolve(ok(undefined));
    await flushMicrotasks();
    expect(h.signal()?.aborted).toBe(false);
    h.acknowledgment.resolve();
    expect((await first.result).status).toBe('applied');
    await clock.tickAsync(200);
    expect(h.signal()?.aborted).toBe(false);
    const second = h.client.enqueueIntent('next turn');
    await flushMicrotasks();
    expect(h.sent).toHaveLength(2);
    h.responses[1].resolve(createMockEmptyResponse(h.sent[1].id));
    expect((await second.result).status).toBe('applied');
  });

  it('does not resolve replacement flush waiters with the retired acknowledgment response', async () => {
    const h = await setup();
    h.client.chartManager.setDimensions({ columns: 10, rows: 6 });
    const first = h.client.flushUpdates();
    await flushMicrotasks();
    h.responses[0].resolve(createMockEmptyResponse(h.sent[0].id));
    await flushMicrotasks();
    h.client.chartManager.setDimensions({ columns: 11, rows: 6 });
    const retiredWaiter = h.client.flushUpdates();
    const nextResponse = deferred<MaelstromResponse>();
    const replacementProcess = mock(async ({ id }: ChartRequestMessage) =>
      createMockEmptyResponse(id),
    ).mockImplementationOnce(() => nextResponse.promise);
    h.client.setConnector(createMockConnector({ process: replacementProcess }));
    let settled = false;
    const next = h.client.flushUpdates().then((response) => {
      settled = true;
      return response;
    });
    await h.client.connect();
    await flushMicrotasks();
    expect(await first).toBeNull();
    expect(await retiredWaiter).toBeNull();
    expect(settled).toBe(false);
    h.client.chartManager.setDimensions({ columns: 12, rows: 6 });
    const coalesced = mock((_response: MaelstromResponse | null) => {});
    void h.client.flushUpdates().then(coalesced);
    h.acknowledgment.reject(new Error('Old transport completed late'));
    await flushMicrotasks();
    expect(coalesced).not.toHaveBeenCalled();
    const response = createMockEmptyResponse(
      replacementProcess.mock.calls[0][0].id,
    );
    nextResponse.resolve(response);
    expect(await next).toBe(response);
    expect(coalesced.mock.calls).toEqual([[response]]);
  });

  it('fences synchronous callback failure and retains the default finite budget', async () => {
    const h = await setup();
    Object.assign(h.connector, {
      applicationSettled: () => {
        throw new Error('acknowledgment failed synchronously');
      },
    });
    const ticket = h.client.enqueueIntent('first');
    await flushMicrotasks();
    h.responses[0].resolve(createMockEmptyResponse(h.sent[0].id));
    expect((await ticket.result).status).toBe('unknown');
    await expect(h.client.processIntent('retry')).rejects.toThrow(
      'acknowledgment failed synchronously',
    );
    const legacy = new Orchestrator(createMockConnector());
    clients.push(legacy);
    expect(legacy.getConfig().applicationAcknowledgmentTimeoutMs).toBe(60_000);
  });

  it.each([
    'direct',
    'wrapped',
    'cyclic wrapped',
    'copied wrapper',
    'lazy cause',
    'late terminal',
    'non-enumerable terminal',
  ] as const)(
    'keeps %s request-owned acknowledgment evidence out of later caller fences',
    async (kind) => {
      const h = await setup();
      const first = h.client.enqueueIntent('First request');
      await flushMicrotasks();
      const terminal = {
        type: 'refused',
        version: AGENT_WIRE_VERSION,
        inputId: h.sent[0].id,
        code: 'opaque_diagnostic',
        error: 'The application outcome is unknown.',
        continuation: 'fenced',
      } as const;
      const owned = new WireEngineError(
        terminal.error,
        terminal.code,
        terminal,
      );
      const wrapped = new Error(terminal.error, {
        cause: new Error('Request-owned evidence', { cause: owned }),
      });
      if (kind === 'cyclic wrapped') owned.cause = wrapped;
      const readCause = mock(() => owned);
      let original: Error = Object.assign(wrapped, { code: terminal.code });
      switch (kind) {
        case 'direct':
          original = owned;
          break;
        case 'copied wrapper':
          original = Object.assign(new Error(terminal.error), owned);
          break;
        case 'lazy cause':
        case 'late terminal':
        case 'non-enumerable terminal':
          original = Object.assign(new Error(terminal.error), {
            code: terminal.code,
          });
          if (kind === 'lazy cause')
            Object.defineProperty(original, 'cause', { get: readCause });
          if (kind === 'non-enumerable terminal')
            Object.defineProperty(original, 'agentOutcome', {
              value: terminal,
            });
          break;
      }
      h.responses[0].resolve(createMockEmptyResponse(h.sent[0].id));
      await flushMicrotasks();
      h.acknowledgment.reject(original);
      const result = await first.result;
      expect(result).toMatchObject({ status: 'unknown' });
      if (result.status !== 'unknown')
        throw new Error('Expected uncertain settlement');
      expect(result.error).toBe(original);
      if (kind === 'direct') expect(result.agentOutcome).toEqual(terminal);
      expect(h.signal()?.aborted).toBe(true);
      if (kind === 'late terminal') {
        Object.defineProperty(original, 'agentOutcome', { value: terminal });
        original.message = 'Changed after retirement';
      }

      const later = await h.client
        .processIntent('Later request')
        .catch((error: unknown) => error);
      for (const fence of [later, h.signal()?.reason]) {
        expect(fence).not.toBe(original);
        expect(fence).toMatchObject({
          message: terminal.error,
          code: terminal.code,
        });
        expect(fence).not.toHaveProperty('agentOutcome');
        expect(fence).not.toHaveProperty('cause');
      }
      expect(readCause).not.toHaveBeenCalled();
      expect(h.sent).toHaveLength(1);
    },
  );
});

describe('shared application fence errors', () => {
  it('does not read foreign getters on ordinary or redacted wrappers', () => {
    const read = mock(() => {
      throw new Error('Getter ran');
    });
    const wrapper = Object.defineProperties(new Error(), {
      name: { get: read },
      message: { get: read },
      code: { get: read },
      cause: { get: read },
    });
    expect(applicationFenceError(wrapper)).not.toBe(wrapper);
    expect(coalescedFlushError(wrapper)).not.toBe(wrapper);
    Object.defineProperty(wrapper, 'agentOutcome', { get: read });
    const fence = applicationFenceError(wrapper);
    expect(fence).toBeInstanceOf(Error);
    expect(fence).not.toBe(wrapper);
    expect(fence.message).toBeTruthy();
    expect(fence).not.toHaveProperty('agentOutcome');
    expect(fence).not.toHaveProperty('cause');
    expect(read).not.toHaveBeenCalled();
  });

  it('does not expose evidence when descriptors throw or the cause chain is too deep', () => {
    let nested = new Error('Deep cause');
    for (let depth = 0; depth < 1024; depth++)
      nested = new Error('Wrapper', { cause: nested });
    const hidden = new Proxy(new Error('Opaque cause'), {
      getOwnPropertyDescriptor() {
        throw new Error('Descriptor unavailable');
      },
    });
    const revoked = Proxy.revocable(new Error('Revoked'), {});
    revoked.revoke();
    const prototypeLoop: Error = new Proxy(new Error('Prototype loop'), {
      getPrototypeOf: () => prototypeLoop,
    });
    for (const error of [
      nested,
      new Error('Wrapper', { cause: hidden }),
      revoked.proxy,
      prototypeLoop,
    ]) {
      for (const fence of [
        applicationFenceError(error),
        coalescedFlushError(error),
      ]) {
        expect(fence).toBeInstanceOf(Error);
        expect(fence).not.toBe(error);
        expect(fence).not.toHaveProperty('cause');
        expect(fence).not.toHaveProperty('agentOutcome');
      }
    }
  });

  it('recognizes inherited terminal data without using a foreign property read', () => {
    const parent = Object.assign(new Error('Request refused'), {
      agentOutcome: {
        type: 'refused',
        version: AGENT_WIRE_VERSION,
        inputId: MessageId(),
        error: 'Request refused',
        code: 'opaque_diagnostic',
        continuation: 'fenced',
      },
      code: 'opaque_diagnostic',
    });
    const read = mock(() => {
      throw new Error('Property read');
    });
    const wrapper = new Proxy(Object.setPrototypeOf(new Error(), parent), {
      get: read,
    });
    for (const fence of [
      applicationFenceError(wrapper),
      coalescedFlushError(wrapper),
    ]) {
      expect(fence).toMatchObject({
        message: 'Request refused',
        code: 'opaque_diagnostic',
      });
      expect(fence).not.toHaveProperty('agentOutcome');
    }
    expect(read).not.toHaveBeenCalled();
  });
});
