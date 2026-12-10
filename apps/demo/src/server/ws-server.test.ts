import {
  HEARTBEAT_PING_FRAME,
  HEARTBEAT_PONG_FRAME,
} from '@maelstrom-co/connectors';
import type { Engine } from '@maelstrom-co/engine';
import {
  AcknowledgedAssistantMessage,
  AGENT_WIRE_VERSION,
  type AgentEvent,
  AgentInputMessage,
  AssistantInjectionMessage,
  type ChartRequest,
  ChartRequestMessage,
  decodeServerEnvelope,
  encodeEnvelope,
  HistoryGetMessage,
  InstanceId,
  MessageId,
  ok,
  SessionId,
  VariantName,
  VesselId,
} from '@maelstrom-co/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';

import * as dispatch from './dispatch';
import * as frameSize from './frame-size';

// Mock factories are hoisted, so their shared state must be initialized first.
const createEngineMock = vi.hoisted(() => vi.fn());
vi.mock('@maelstrom-co/engine', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@maelstrom-co/engine')>()),
  createEngine: createEngineMock,
}));

import { buildSharedEngine } from './local-planner';
import {
  createWebSocketHandlers,
  type SocketData,
  truncateCloseReason,
} from './ws-server';

/**
 * Minimal stand-in for Bun.ServerWebSocket<SocketData> — only what the
 * handlers touch. `helloReceived` defaults to `true`, matching localhost
 * with a server-owned key. Browser-key fallback starts it false until the
 * playground.hello frame arrives.
 */
function makeFakeWs(helloReceived = true) {
  const sent: string[] = [];
  let closedWith: { code: number; reason: string } | null = null;
  return {
    data: {
      helloReceived,
    } as SocketData,
    sent,
    get closedWith() {
      return closedWith;
    },
    send(data: string) {
      sent.push(data);
    },
    close(code: number, reason: string) {
      closedWith = { code, reason };
    },
  };
}

const chartRequest = encodeEnvelope(
  ChartRequestMessage({
    sessionId: SessionId('s-1'),
    request: {
      type: 'chart_request',
      context: {
        updateReasons: [{ type: 'user_intent', intent: 'hi' }],
        chartDimensions: { rows: 8, columns: 12 },
        layoutMode: 'grid',
      },
      instances: [],
      vessels: [],
      layout: { type: 'grid', positions: [] },
    },
  }),
);

function asFrame(text: string, format: 'text' | 'buffer') {
  return format === 'text' ? text : Buffer.from(`[${text}]`).subarray(1, -1);
}

/** A stub Engine whose handled messages always succeed. */
function stubEngine(): Engine {
  return {
    openConnection: () => {
      throw new Error('unexpected streaming connection');
    },
    handle: async (message) => {
      switch (message.type) {
        case 'assistant_message':
          return ok({
            type: 'assistant_message_result',
            sessionId: message.sessionId,
            id: message.id,
            outcome: 'inserted',
          });
        case 'chart_request':
          return ok({
            type: 'chart_response',
            sessionId: message.sessionId,
            id: message.id,
            response: {
              type: 'maelstrom_response',
              requestId: message.id,
              userMessage: 'done',
              rationale: 'because',
              executionPlan: [],
              layout: { type: 'grid', positions: [] },
            },
          });
        default: {
          // Keep surprising call sites loud if EngineMessage gains arms.
          const unexpected: never = message;
          throw new Error(
            `stubEngine cannot handle ${(unexpected as { type: string }).type}`,
          );
        }
      }
    },
    getHistory: async () => {
      throw new Error('getHistory not stubbed');
    },
  };
}

const notes = InstanceId('notes-main');

async function uiOnlyEngine() {
  const { createEngine, createInMemoryStore } = await vi.importActual<
    typeof import('@maelstrom-co/engine')
  >('@maelstrom-co/engine');
  return createEngine({
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    retry: false,
    history: { store: createInMemoryStore() },
    planner: async () =>
      ok({
        type: 'plan',
        userMessage: 'Here you go.',
        rationale: 'Asked for it.',
        executionPlan: [],
        layout: {
          positions: [
            {
              instanceId: notes,
              position: { row: 0, column: 6 },
              size: { width: 6, height: 4 },
            },
          ],
        },
      }),
  });
}

describe('truncateCloseReason (Finding #1)', () => {
  it('cuts a multibyte string on a valid UTF-8 character boundary, never mid-character', () => {
    // An em dash is 3 UTF-8 bytes; placed so the 123-byte RFC 6455 cap lands
    // inside it. A naive code-unit slice(0, 123) keeps the dash's first two
    // bytes without its third -- invalid UTF-8, which is exactly what makes
    // Bun report close code 1003 instead of the caller's actual code.
    const message = `${'a'.repeat(121)}—${'b'.repeat(10)}`;
    const truncated = truncateCloseReason(message);
    const bytes = new TextEncoder().encode(truncated);
    expect(bytes.length).toBeLessThanOrEqual(123);
    // A fatal decoder throws on a boundary landing mid-character instead of
    // silently emitting a U+FFFD replacement -- round-tripping through it
    // proves the cut point is valid.
    expect(() =>
      new TextDecoder('utf-8', { fatal: true }).decode(bytes),
    ).not.toThrow();
    expect(truncated).toBe('a'.repeat(121));
  });

  it('returns the input unchanged when it already fits within the byte cap', () => {
    expect(truncateCloseReason('short reason')).toBe('short reason');
  });
});

describe('createWebSocketHandlers pre-hello frame handling', () => {
  it.each(['text', 'buffer'] as const)(
    'closes a %s hello over the test budget before decoding or dispatch',
    async (format) => {
      const text = JSON.stringify({
        type: 'playground.hello',
        sessionId: 's-1',
        apiKey: 'sk-visitor-key-1234567',
      });
      const raw = asFrame(text, format);
      const handlers = createWebSocketHandlers({
        sharedEngine: null,
        sharedEngineInitError: null,
      });
      const ws = makeFakeWs(false);
      const socket = ws as unknown as Parameters<typeof handlers.message>[0];
      const original = frameSize.rejectOversizedFrame;
      const size = vi
        .spyOn(frameSize, 'rejectOversizedFrame')
        .mockImplementationOnce((message) => original(message, 4));
      const classify = vi.spyOn(dispatch, 'dispatchFrame');
      const parse = vi.spyOn(JSON, 'parse');
      const decode =
        typeof raw === 'string' ? undefined : vi.spyOn(raw, 'toString');
      createEngineMock.mockClear();
      try {
        await handlers.message(socket, raw);
        expect(size.mock.calls[0]?.[0]).toBe(raw);
        expect(ws.closedWith).toEqual({
          code: 1009,
          reason: 'Workspace frame too large',
        });
        expect(ws.sent).toEqual([]);
        expect(ws.data.helloReceived).toBe(false);
        expect(createEngineMock).not.toHaveBeenCalled();
        expect(classify).not.toHaveBeenCalled();
        expect(parse.mock.calls.some(([input]) => input === text)).toBe(false);
        if (decode) expect(decode).not.toHaveBeenCalled();
      } finally {
        decode?.mockRestore();
        parse.mockRestore();
        classify.mockRestore();
        size.mockRestore();
      }
    },
  );

  it('reports configured model metadata only to opted-in sockets without requiring an Engine', () => {
    const handlers = createWebSocketHandlers({
      sharedEngine: null,
      sharedEngineInitError: null,
    });
    const ws = makeFakeWs(false);
    const socket = ws as unknown as Parameters<typeof handlers.message>[0];
    handlers.open?.(socket);
    expect(ws.sent).toEqual([]);
    ws.data.reportMetadata = true;
    handlers.open?.(socket);
    expect(JSON.parse(ws.sent[0]!)).toMatchObject({
      type: 'playground.metadata',
      source: 'server-configuration',
      engineModel: expect.any(String),
    });
    expect(ws.data.helloReceived).toBe(false);
  });
  it('builds a connection engine from a browser key before dispatching local requests', async () => {
    createEngineMock.mockReturnValue(stubEngine());
    const handlers = createWebSocketHandlers({
      sharedEngine: null,
      sharedEngineInitError: null,
    });
    const ws = makeFakeWs(false);
    const socket = ws as unknown as Parameters<typeof handlers.message>[0];

    await handlers.message(
      socket,
      JSON.stringify({
        type: 'playground.hello',
        sessionId: 's-1',
        apiKey: 'sk-visitor-key-1234567',
      }),
    );
    await handlers.message(socket, chartRequest);

    expect(ws.data.helloReceived).toBe(true);
    expect(ws.sent).toHaveLength(1);
    expect(ws.sent[0]).toContain('maelstrom_response');
  });

  // 1008 is the client's "never retry this" signal, so it has to stay
  // reserved for closes a reconnect genuinely cannot fix. A garbled first
  // frame is not one of those: the reconnecting socket sends its handshake
  // again and would succeed. Using 1008 here would strand the visitor on a
  // transient fault with the circuit breaker open.
  it('rejects an undecodable pre-hello frame with a retryable code, not the terminal 1008', async () => {
    const handlers = createWebSocketHandlers({
      sharedEngine: null,
      sharedEngineInitError: null,
    });

    // Browser-key localhost and the hosted Durable Object both have a real
    // pre-hello window. Undecodable traffic must remain retryable in either.
    const ws = makeFakeWs(false);
    await handlers.message(
      ws as unknown as Parameters<typeof handlers.message>[0],
      JSON.stringify({ type: 'not-a-protocol-envelope' }),
    );

    expect(ws.closedWith?.code).toBe(1002);
    expect(ws.closedWith?.code).not.toBe(1008);
  });
});

describe('createWebSocketHandlers send paths (local mode)', () => {
  it.each([false, true])(
    'replies to an invalid first envelope after hello, diagnostics: %s',
    async (enabled) => {
      const handlers = createWebSocketHandlers({
        sharedEngine: stubEngine(),
        sharedEngineInitError: null,
      });
      const ws = makeFakeWs();
      ws.data.reportMetadata = enabled;
      await handlers.message(
        ws as unknown as Parameters<typeof handlers.message>[0],
        JSON.stringify({
          type: 'chart_request',
          id: 'invalid-first',
          sessionId: 's-1',
        }),
      );
      expect(ws.sent).toHaveLength(1);
      expect(JSON.parse(ws.sent[0]!)).toMatchObject({
        type: 'engine.error',
        requestId: 'invalid-first',
        sessionId: 's-1',
        code: 'invalid_envelope',
      });
    },
  );
  // makeFakeWs() defaults to the server-owned key path, which dispatches
  // without waiting for a browser handshake.
  it.each(['text', 'buffer'] as const)(
    'sends a maelstrom_response for a %s chart_request',
    async (format) => {
      const handlers = createWebSocketHandlers({
        sharedEngine: stubEngine(),
        sharedEngineInitError: null,
      });

      const ws = makeFakeWs();
      await handlers.message(
        ws as unknown as Parameters<typeof handlers.message>[0],
        asFrame(chartRequest, format),
      );

      // Regression guard: deleting `case 'reply': ws.send(result.wire)` from
      // createWebSocketHandlers would leave this suite green without this
      // assertion, since nothing else in the file drives a real chart_request
      // through to a reply.
      expect(ws.sent).toHaveLength(1);
      expect(ws.sent[0]).toContain('maelstrom_response');
    },
  );

  it('sends no result or error frame for a legacy assistant_message', async () => {
    const handlers = createWebSocketHandlers({
      sharedEngine: await uiOnlyEngine(),
      sharedEngineInitError: null,
    });
    const ws = makeFakeWs();
    const assistantFrame = encodeEnvelope(
      AssistantInjectionMessage({
        sessionId: SessionId('s-1'),
        content: 'seeded note',
        id: MessageId('inj-1'),
      }),
    );

    await handlers.message(
      ws as unknown as Parameters<typeof handlers.message>[0],
      assistantFrame,
    );

    expect(withoutHistoryFrames(ws.sent)).toHaveLength(0);
  });

  it('sends a correlated result for an acknowledged assistant_message', async () => {
    const handlers = createWebSocketHandlers({
      sharedEngine: await uiOnlyEngine(),
      sharedEngineInitError: null,
    });
    const ws = makeFakeWs();
    const assistantFrame = encodeEnvelope(
      AcknowledgedAssistantMessage({
        sessionId: SessionId('s-1'),
        content: 'seeded note',
        id: MessageId('inj-1'),
      }),
    );

    await handlers.message(
      ws as unknown as Parameters<typeof handlers.message>[0],
      assistantFrame,
    );

    const replies = withoutHistoryFrames(ws.sent);
    expect(replies).toHaveLength(1);
    const decoded = decodeServerEnvelope(replies[0]);
    expect(decoded.ok).toBe(true);
    if (
      !decoded.ok ||
      decoded.value.type !== 'engine.assistant_message.result'
    ) {
      throw new Error('expected engine.assistant_message.result');
    }
    expect(decoded.value.requestId).toBe(MessageId('inj-1'));
    expect(decoded.value.outcome).toBe('inserted');
  });

  it('answers a heartbeat ping with exactly the pong frame', async () => {
    const handlers = createWebSocketHandlers({
      sharedEngine: null,
      sharedEngineInitError: null,
    });

    const ws = makeFakeWs();
    await handlers.message(
      ws as unknown as Parameters<typeof handlers.message>[0],
      HEARTBEAT_PING_FRAME,
    );

    // Regression guard: deleting `case 'heartbeat': ws.send(HEARTBEAT_PONG_FRAME)`
    // leaves this suite green without this assertion.
    expect(ws.sent).toEqual([HEARTBEAT_PONG_FRAME]);
  });
});

describe('createWebSocketHandlers agent frames (UI-only route)', () => {
  const chart: ChartRequest = {
    type: 'chart_request',
    context: {
      updateReasons: [{ type: 'user_intent', intent: 'hi' }],
      chartDimensions: { rows: 8, columns: 12 },
      layoutMode: 'grid',
    },
    instances: [
      {
        instanceId: notes,
        vesselId: VesselId('notes'),
        variant: VariantName('main'),
      },
    ],
    vessels: [
      {
        id: VesselId('notes'),
        name: 'Notes',
        description: 'A notes list',
        defaultVariant: VariantName('main'),
        variants: {
          [VariantName('main')]: {
            description: 'All notes',
            props: {},
            minSize: { width: 2, height: 2 },
            actions: [],
          },
        },
      },
    ],
    layout: {
      type: 'grid',
      positions: [
        {
          instanceId: notes,
          position: { row: 0, column: 0 },
          size: { width: 6, height: 4 },
        },
      ],
    },
  };

  function agentEvents(sent: readonly string[]): AgentEvent[] {
    return sent.flatMap((wire) => {
      const decoded = decodeServerEnvelope(wire);
      return decoded.ok && decoded.value.type === 'engine.agent.event'
        ? [decoded.value.event]
        : [];
    });
  }

  it('dispatches a ui_applied frame while the utterance send on the same socket is still pending, and settles the run', async () => {
    const { createEngine } = await vi.importActual<
      typeof import('@maelstrom-co/engine')
    >('@maelstrom-co/engine');
    const engine = createEngine({
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      retry: false,
      planner: async () =>
        ok({
          type: 'plan',
          userMessage: 'Here you go.',
          rationale: 'Asked for it.',
          executionPlan: [],
          layout: {
            positions: [
              {
                instanceId: notes,
                position: { row: 0, column: 6 },
                size: { width: 6, height: 4 },
              },
            ],
          },
        }),
    });
    const handlers = createWebSocketHandlers({
      sharedEngine: engine,
      sharedEngineInitError: null,
    });
    const ws = makeFakeWs();
    const socket = ws as unknown as Parameters<typeof handlers.message>[0];

    let utteranceHandled = false;
    const utteranceFrame = Promise.resolve(
      handlers.message(
        socket,
        encodeEnvelope(
          AgentInputMessage({
            sessionId: SessionId('s-1'),
            input: {
              type: 'utterance',
              version: AGENT_WIRE_VERSION,
              inputId: MessageId('input-1'),
              text: 'hi',
              source: 'text',
              chart,
            },
          }),
        ),
      ),
    ).then(() => {
      utteranceHandled = true;
    });

    await vi.waitFor(() => {
      expect(agentEvents(ws.sent).map((event) => event.type)).toContain(
        'ui_change',
      );
    });
    const change = agentEvents(ws.sent).find(
      (event) => event.type === 'ui_change',
    );
    if (change?.type !== 'ui_change') throw new Error('expected ui_change');
    expect(utteranceHandled).toBe(false);
    expect(agentEvents(ws.sent).map((event) => event.type)).not.toContain(
      'finished',
    );

    await handlers.message(
      socket,
      encodeEnvelope(
        AgentInputMessage({
          sessionId: SessionId('s-1'),
          input: {
            type: 'ui_applied',
            acknowledgmentId: MessageId(),
            status: 'applied',
            version: AGENT_WIRE_VERSION,
            changeId: change.changeId,
            chart,
            actionOutcomes: [],
          },
        }),
      ),
    );
    await utteranceFrame;

    const settled = agentEvents(ws.sent).slice(-2);
    expect(settled[0]).toMatchObject({
      type: 'message',
      delta: 'Here you go.',
    });
    expect(settled[1]).toMatchObject({ type: 'finished', ok: true });
  });

  async function sendAcknowledgedUtterance(
    handlers: ReturnType<typeof createWebSocketHandlers>,
    ws: ReturnType<typeof makeFakeWs>,
    format: 'text' | 'buffer' = 'text',
  ) {
    const socket = ws as unknown as Parameters<typeof handlers.message>[0];
    const frame = encodeEnvelope(
      AgentInputMessage({
        sessionId: SessionId('s-1'),
        input: {
          type: 'utterance',
          version: AGENT_WIRE_VERSION,
          inputId: MessageId('input-1'),
          text: 'move the notes',
          source: 'text',
          chart,
        },
      }),
    );
    const utteranceFrame = handlers.message(socket, asFrame(frame, format));
    await vi.waitFor(() => {
      expect(agentEvents(ws.sent).map((event) => event.type)).toContain(
        'ui_change',
      );
    });
    const change = agentEvents(ws.sent).find(
      (event) => event.type === 'ui_change',
    );
    if (change?.type !== 'ui_change') throw new Error('expected ui_change');
    await handlers.message(
      socket,
      encodeEnvelope(
        AgentInputMessage({
          sessionId: SessionId('s-1'),
          input: {
            type: 'ui_applied',
            acknowledgmentId: MessageId(),
            status: 'applied',
            version: AGENT_WIRE_VERSION,
            changeId: change.changeId,
            chart,
            actionOutcomes: [],
          },
        }),
      ),
    );
    await utteranceFrame;
  }

  it('settles an utterance from a sliced Buffer on the native route', async () => {
    const handlers = createWebSocketHandlers({
      sharedEngine: await uiOnlyEngine(),
      sharedEngineInitError: null,
    });
    const ws = makeFakeWs();
    await sendAcknowledgedUtterance(handlers, ws, 'buffer');
    expect(agentEvents(ws.sent).at(-1)).toMatchObject({
      type: 'finished',
      ok: true,
    });
  });

  async function requestHistory(
    handlers: ReturnType<typeof createWebSocketHandlers>,
    ws: ReturnType<typeof makeFakeWs>,
    sessionId = SessionId('s-1'),
  ) {
    const before = ws.sent.length;
    await handlers.message(
      ws as unknown as Parameters<typeof handlers.message>[0],
      encodeEnvelope(
        HistoryGetMessage({ sessionId, id: MessageId('history-1') }),
      ),
    );
    expect(ws.sent).toHaveLength(before + 1);
    const decoded = decodeServerEnvelope(ws.sent[before]);
    if (!decoded.ok) throw new Error('expected a decodable reply');
    return decoded.value;
  }

  it('answers a history request before any agent input from the engine history store, empty', async () => {
    const handlers = createWebSocketHandlers({
      sharedEngine: await uiOnlyEngine(),
      sharedEngineInitError: null,
    });
    const ws = makeFakeWs();

    expect(await requestHistory(handlers, ws)).toEqual({
      type: 'engine.history.response',
      requestId: MessageId('history-1'),
      entries: [],
    });
  });

  it('answers a history request after an agent utterance with that turn from the transcript', async () => {
    const handlers = createWebSocketHandlers({
      sharedEngine: await uiOnlyEngine(),
      sharedEngineInitError: null,
    });
    const ws = makeFakeWs();
    await sendAcknowledgedUtterance(handlers, ws);

    const reply = await requestHistory(handlers, ws);

    if (reply.type !== 'engine.history.response')
      throw new Error('expected engine.history.response');
    expect(reply.requestId).toBe(MessageId('history-1'));
    expect(reply.entries).toHaveLength(1);
    expect(reply.entries[0]).toMatchObject({
      kind: 'turn',
      sessionId: SessionId('s-1'),
      userIntent: 'move the notes',
      assistantMessage: 'Here you go.',
    });
  });

  it('records an acknowledged injection after an utterance in the transcript and shows it in the next history reply', async () => {
    const handlers = createWebSocketHandlers({
      sharedEngine: await uiOnlyEngine(),
      sharedEngineInitError: null,
    });
    const ws = makeFakeWs();
    await sendAcknowledgedUtterance(handlers, ws);
    const before = ws.sent.length;

    await handlers.message(
      ws as unknown as Parameters<typeof handlers.message>[0],
      encodeEnvelope(
        AcknowledgedAssistantMessage({
          sessionId: SessionId('s-1'),
          id: MessageId('inject-1'),
          content: 'Anything else?',
        }),
      ),
    );

    const replies = withoutHistoryFrames(ws.sent.slice(before));
    expect(replies).toHaveLength(1);
    expect(JSON.parse(replies[0]!)).toEqual({
      type: 'engine.assistant_message.result',
      requestId: 'inject-1',
      sessionId: 's-1',
      outcome: 'inserted',
    });
    const reply = await requestHistory(handlers, ws);
    if (reply.type !== 'engine.history.response')
      throw new Error('expected engine.history.response');
    expect(reply.entries.map((entry) => entry.kind)).toEqual([
      'turn',
      'injection',
    ]);
    expect(reply.entries[1]).toMatchObject({
      id: MessageId('inject-1'),
      content: 'Anything else?',
    });
  });

  it('answers a history request for another session with session_mismatch while an agent session is open', async () => {
    const handlers = createWebSocketHandlers({
      sharedEngine: await uiOnlyEngine(),
      sharedEngineInitError: null,
    });
    const ws = makeFakeWs();
    await sendAcknowledgedUtterance(handlers, ws);

    expect(
      await requestHistory(handlers, ws, SessionId('other-session')),
    ).toMatchObject({
      type: 'engine.error',
      requestId: MessageId('history-1'),
      sessionId: SessionId('other-session'),
      code: 'session_mismatch',
    });
  });

  for (const [label, injection] of [
    [
      'an acknowledged',
      AcknowledgedAssistantMessage({
        sessionId: SessionId('s-1'),
        id: MessageId('inject-1'),
        content: 'Welcome back.',
      }),
    ],
    [
      'a legacy',
      AssistantInjectionMessage({
        sessionId: SessionId('s-1'),
        id: MessageId('inject-1'),
        content: 'Welcome back.',
      }),
    ],
  ] as const) {
    it(`gives a later chart_request planner ${label} injection made while an agent session is open`, async () => {
      const { createEngine, createInMemoryStore } = await vi.importActual<
        typeof import('@maelstrom-co/engine')
      >('@maelstrom-co/engine');
      const plannerHistories: unknown[] = [];
      const handlers = createWebSocketHandlers({
        sharedEngine: createEngine({
          logger: { debug() {}, info() {}, warn() {}, error() {} },
          retry: false,
          history: { store: createInMemoryStore() },
          planner: async (input) => {
            plannerHistories.push(input.history);
            return ok({
              type: 'plan',
              userMessage: 'Here you go.',
              rationale: 'Asked for it.',
              executionPlan: [],
              layout: { positions: [] },
            });
          },
        }),
        sharedEngineInitError: null,
      });
      const ws = makeFakeWs();
      const socket = ws as unknown as Parameters<typeof handlers.message>[0];
      await sendAcknowledgedUtterance(handlers, ws);
      plannerHistories.length = 0;

      await handlers.message(socket, encodeEnvelope(injection));
      await handlers.message(socket, chartRequest);

      expect(plannerHistories).toEqual([
        expect.arrayContaining([
          { role: 'assistant', content: 'Welcome back.' },
        ]),
      ]);
      expect(await historyKinds(handlers, ws)).toEqual(['turn', 'injection']);
    });
  }

  it('rejects a playground.hello on a live connection and keeps the transcript', async () => {
    const handlers = createWebSocketHandlers({
      sharedEngine: await uiOnlyEngine(),
      sharedEngineInitError: null,
    });
    const ws = makeFakeWs();
    await sendAcknowledgedUtterance(handlers, ws);
    const before = ws.sent.length;

    await handlers.message(
      ws as unknown as Parameters<typeof handlers.message>[0],
      JSON.stringify({
        type: 'playground.hello',
        sessionId: 's-1',
        apiKey: 'sk-visitor-key-1234567',
      }),
    );

    expect(ws.sent).toHaveLength(before + 1);
    expect(JSON.parse(ws.sent[before]!)).toMatchObject({
      type: 'engine.error',
      code: 'invalid_envelope',
    });
    expect(await historyKinds(handlers, ws)).toEqual(['turn']);
  });

  async function injectAcknowledged(
    handlers: ReturnType<typeof createWebSocketHandlers>,
    ws: ReturnType<typeof makeFakeWs>,
    id: MessageId,
  ) {
    const before = ws.sent.length;
    await handlers.message(
      ws as unknown as Parameters<typeof handlers.message>[0],
      encodeEnvelope(
        AcknowledgedAssistantMessage({
          sessionId: SessionId('s-1'),
          id,
          content: 'Welcome back.',
        }),
      ),
    );
    const replies = withoutHistoryFrames(ws.sent.slice(before));
    expect(replies).toHaveLength(1);
    return JSON.parse(replies[0]!) as unknown;
  }

  async function historyKinds(
    handlers: ReturnType<typeof createWebSocketHandlers>,
    ws: ReturnType<typeof makeFakeWs>,
  ) {
    const reply = await requestHistory(handlers, ws);
    if (reply.type !== 'engine.history.response')
      throw new Error('expected engine.history.response');
    return reply.entries.map((entry) => entry.kind);
  }

  it('records an acknowledged injection sent before the first utterance in the transcript, ahead of that turn', async () => {
    const handlers = createWebSocketHandlers({
      sharedEngine: await uiOnlyEngine(),
      sharedEngineInitError: null,
    });
    const ws = makeFakeWs();

    expect(
      await injectAcknowledged(handlers, ws, MessageId('greeting-1')),
    ).toMatchObject({ outcome: 'inserted' });
    await sendAcknowledgedUtterance(handlers, ws);

    expect(await historyKinds(handlers, ws)).toEqual(['injection', 'turn']);
  });

  it('dedupes an acknowledged injection id sent again after the first utterance', async () => {
    const handlers = createWebSocketHandlers({
      sharedEngine: await uiOnlyEngine(),
      sharedEngineInitError: null,
    });
    const ws = makeFakeWs();

    expect(
      await injectAcknowledged(handlers, ws, MessageId('greeting-1')),
    ).toMatchObject({ outcome: 'inserted' });
    await sendAcknowledgedUtterance(handlers, ws);

    expect(
      await injectAcknowledged(handlers, ws, MessageId('greeting-1')),
    ).toMatchObject({ outcome: 'deduped' });
  });

  it('records a legacy injection in the open transcript without sending a frame', async () => {
    const handlers = createWebSocketHandlers({
      sharedEngine: await uiOnlyEngine(),
      sharedEngineInitError: null,
    });
    const ws = makeFakeWs();
    await sendAcknowledgedUtterance(handlers, ws);
    const before = ws.sent.length;

    await handlers.message(
      ws as unknown as Parameters<typeof handlers.message>[0],
      encodeEnvelope(
        AssistantInjectionMessage({
          sessionId: SessionId('s-1'),
          id: MessageId('legacy-1'),
          content: 'Anything else?',
        }),
      ),
    );

    expect(withoutHistoryFrames(ws.sent.slice(before))).toHaveLength(0);
    expect(await historyKinds(handlers, ws)).toEqual(['turn', 'injection']);
  });

  it('sends no frame for a legacy injection that belongs to another session', async () => {
    const handlers = createWebSocketHandlers({
      sharedEngine: await uiOnlyEngine(),
      sharedEngineInitError: null,
    });
    const ws = makeFakeWs();
    await sendAcknowledgedUtterance(handlers, ws);
    const before = ws.sent.length;

    await handlers.message(
      ws as unknown as Parameters<typeof handlers.message>[0],
      encodeEnvelope(
        AssistantInjectionMessage({
          sessionId: SessionId('other-session'),
          id: MessageId('legacy-1'),
          content: 'Anything else?',
        }),
      ),
    );

    expect(ws.sent).toHaveLength(before);
    expect(await historyKinds(handlers, ws)).toEqual(['turn']);
  });
});

describe('buildSharedEngine redaction', () => {
  // Long enough to exercise generic key-pattern and exact-match redaction.
  const SENTINEL_KEY = 'sk-sentinelKeyThatMustNeverLeak0123456789ABCDEFGH';

  afterEach(() => {
    createEngineMock.mockReset();
  });

  it('redacts the api key out of both the returned init error and the console warning', () => {
    createEngineMock.mockImplementation(() => {
      throw new Error(`upstream rejected key ${SENTINEL_KEY}`);
    });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      const { engine, initError } = buildSharedEngine(SENTINEL_KEY);

      expect(engine).toBeNull();
      expect(initError).not.toBeNull();
      expect(initError).not.toContain(SENTINEL_KEY);

      const loggedWarning = warnSpy.mock.calls.flat().join(' ');
      expect(loggedWarning).not.toContain(SENTINEL_KEY);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('scrubs the key from the outbound engine.error reply even if sharedEngineInitError were somehow still unredacted', async () => {
    // Exercise the outbound boundary independently of initialization redaction.
    const handlers = createWebSocketHandlers({
      sharedEngine: null,
      sharedEngineInitError: `upstream rejected key ${SENTINEL_KEY}`,
      secrets: [SENTINEL_KEY],
    });

    const ws = makeFakeWs();
    await handlers.message(
      ws as unknown as Parameters<typeof handlers.message>[0],
      chartRequest,
    );

    expect(ws.sent).toHaveLength(1);
    expect(ws.sent[0]).not.toContain(SENTINEL_KEY);
    expect(ws.sent[0]).toContain('engine.error');
  });

  it('passes a redacting logger so request-time provider errors cannot leak the key', () => {
    // Provider errors are logged before outbound wire redaction.
    createEngineMock.mockImplementation(() => ({
      handle: async () => {
        throw new Error('unused');
      },
      cancel: () => undefined,
      getHistory: async () => ok([]),
    }));

    const { engine } = buildSharedEngine(SENTINEL_KEY);
    expect(engine).not.toBeNull();

    const config = createEngineMock.mock.calls.at(-1)?.[0] as
      | { logger?: { error: (m: string, e?: unknown, d?: object) => void } }
      | undefined;
    expect(config?.logger).toBeDefined();

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      config!.logger!.error(
        'LLM call failed',
        new Error(`Incorrect API key provided: ${SENTINEL_KEY}`),
        { messageId: 'msg-1' },
      );
      const logged = errorSpy.mock.calls
        .flat()
        .map((arg) =>
          arg instanceof Error
            ? `${arg.message}\n${arg.stack ?? ''}`
            : typeof arg === 'string'
              ? arg
              : JSON.stringify(arg),
        )
        .join(' ');
      expect(logged).not.toContain(SENTINEL_KEY);
    } finally {
      errorSpy.mockRestore();
    }
  });
});

function withoutHistoryFrames(sent: readonly string[]): string[] {
  return sent.filter((wire) => {
    const decoded = decodeServerEnvelope(wire);
    return !(
      decoded.ok &&
      decoded.value.type === 'engine.agent.event' &&
      decoded.value.event.type === 'history'
    );
  });
}
