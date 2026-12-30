import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  mock,
  spyOn,
} from 'bun:test';

import {
  CloudConnector,
  prepareSessionToken,
  SessionId,
  type SessionHolder,
  type SessionRecoverySnapshot,
} from '@maelstrom-co/client';
import {
  agentAcceptedEvent,
  agentFinishedEvent,
  createTestConnector,
} from '@maelstrom-co/client/_testing';
import {
  AgentEventMessage,
  defineVessel,
  HistoryResponseMessage,
  InstanceId,
  MaelstromResponseMessage,
  MessageId,
  RunId,
  tilingLeafToken,
  VariantName,
  VesselId,
} from '@maelstrom-co/protocol';
import FakeTimers from '@sinonjs/fake-timers';
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from '@testing-library/react';
import {
  Activity,
  StrictMode,
  Suspense,
  startTransition,
  useEffect,
  useRef,
  useState,
} from 'react';

import { createMaelstrom } from './create-maelstrom.js';
import { vessel } from './vessel.js';

class AdmissionSocket {
  static OPEN = 1;
  static instances: AdmissionSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  closeCodes: (number | undefined)[] = [];
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  private openListener?: () => void;
  constructor(readonly url: string) {
    AdmissionSocket.instances.push(this);
  }
  addEventListener(type: string, listener: () => void) {
    if (type === 'open') this.openListener = listener;
  }
  send(data: string) {
    this.sent.push(data);
  }
  close(code?: number) {
    this.closeCodes.push(code);
    this.readyState = 3;
  }
  open() {
    this.readyState = 1;
    this.openListener?.();
  }
  receive(value: unknown) {
    this.onmessage?.({ data: JSON.stringify(value) });
  }
}

const originalWebSocket = globalThis.WebSocket;
const originalLocation = Object.getOwnPropertyDescriptor(
  globalThis,
  'location',
);
const connectors: CloudConnector[] = [];
beforeEach(() => {
  globalThis.WebSocket = AdmissionSocket as unknown as typeof WebSocket;
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: { origin: 'https://app.example' },
  });
  AdmissionSocket.instances = [];
});
afterEach(async () => {
  cleanup();
  await act(async () => {
    await Promise.all(
      connectors.splice(0).map((connector) => connector.disconnect()),
    );
  });
  globalThis.WebSocket = originalWebSocket;
  if (originalLocation)
    Object.defineProperty(globalThis, 'location', originalLocation);
  else Reflect.deleteProperty(globalThis, 'location');
});

async function createSessionHolder(): Promise<SessionHolder> {
  const pair = (await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  const publicJwk = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as {
    crv: 'P-256';
    kty: 'EC';
    x: string;
    y: string;
  };
  const privateJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const privateKey = await crypto.subtle.importKey(
    'jwk',
    privateJwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
  return {
    privateKey,
    publicJwk: {
      crv: publicJwk.crv,
      kty: publicJwk.kty,
      x: publicJwk.x,
      y: publicJwk.y,
    },
  };
}

const initialGrant =
  'e30.eyJqdGkiOiIxMjNlNDU2Ny1lODlhLTQyZDMtYTQ1Ni00MjY2MTQxNzQwMDAifQ.c2ln';
const renewalGrant =
  'e30.eyJqdGkiOiIxMjNlNDU2Ny1lODlhLTQyZDMtYTQ1Ni00MjY2MTQxNzQwMDEifQ.c2ln';
async function waitForAuthentication(socket: AdmissionSocket) {
  for (let attempt = 0; attempt < 1_000; attempt++) {
    if (
      socket.sent.some((raw) => JSON.parse(raw).type === 'runtime.authenticate')
    )
      return;
    await Bun.sleep(1);
  }
  throw new Error('Timed out waiting for Cloud authentication.');
}
async function openAndReady(socket: AdmissionSocket, message: unknown) {
  socket.open();
  await waitForAuthentication(socket);
  socket.receive(message);
}

async function explicitIntent(sessionId = 'caller-session') {
  const callback = mock(async () => ({
    sessionId,
    token: initialGrant,
    expiresAt: Date.now() + 300_000,
  }));
  const prepared = prepareSessionToken(
    { operation: 'create', sessionId },
    callback,
  );
  const authority = await prepared;
  const sessionHolder = await createSessionHolder();
  const connector = () => {
    const value = new CloudConnector({
      url: 'wss://runtime.example/connect',
      projectId: 'project-1',
      sessionId,
      sessionToken: authority,
      sessionHolder,
    });
    connectors.push(value);
    return value;
  };
  return { callback, prepared, authority, connector, sessionId };
}

function lastSocket() {
  const socket = AdmissionSocket.instances.at(-1);
  if (!socket) throw new Error('Expected admission socket');
  return socket;
}

function ready(
  sessionId: string,
  expiresAt: number,
  connectionId = 'connection-1',
) {
  return {
    type: 'runtime.ready',
    protocol: 'session-jwt-v2',
    projectId: 'project-1',
    sessionId,
    lifecycleGeneration: 1,
    connectionId,
    bindingRevision: 1,
    tokenGeneration: 1,
    expiresAt,
    resume: false,
  };
}

describe('Provider Cloud admission', () => {
  it('renders saved completions separately from recorded unknown outcomes across repeated reads and real remount', async () => {
    const owner = await explicitIntent();
    const m = createMaelstrom({ vessels: [] }).with((context) => ({
      useRecoveryContext: context.useMaelstromContext,
    }));
    function Recovery() {
      const { orchestrator } = m.useRecoveryContext();
      const [snapshot, setSnapshot] = useState<SessionRecoverySnapshot | null>(
        null,
      );
      return (
        <>
          <button
            type="button"
            onClick={async () =>
              setSnapshot(
                await orchestrator.getRecoverySnapshot(
                  SessionId(owner.sessionId),
                ),
              )
            }
          >
            Restore
          </button>
          <ol aria-label="Completed history">
            {snapshot?.entries.map((entry) => (
              <li key={entry.id}>
                {entry.kind === 'turn' ? entry.assistantMessage : entry.content}
              </li>
            ))}
          </ol>
          <aside aria-label="Unknown outcomes">
            {snapshot?.unknownAttempts.map((attempt) => (
              <p key={attempt.inputId}>Outcome unknown</p>
            ))}
          </aside>
        </>
      );
    }
    const tree = () => (
      <StrictMode>
        <m.Provider connector={owner.connector()} sessionId={owner.sessionId}>
          <Recovery />
        </m.Provider>
      </StrictMode>
    );
    const snapshot = {
      entries: [
        {
          kind: 'turn',
          id: 'completed-input',
          sessionId: owner.sessionId,
          timestamp: 1,
          userIntent: 'saved',
          assistantMessage: 'Saved reply',
        },
      ],
      unknownAttempts: [{ inputId: 'interrupted-input', outcome: 'unknown' }],
    };
    for (let mount = 0; mount < 2; mount++) {
      const view = render(tree());
      await waitFor(() => expect(lastSocket().readyState).toBe(0));
      const socket = lastSocket();
      await act(async () => {
        await openAndReady(
          socket,
          ready(owner.sessionId, owner.authority.expiresAt),
        );
      });
      for (let read = 0; read < 2; read++) {
        fireEvent.click(view.getByText('Restore'));
        await waitFor(() =>
          expect(JSON.parse(socket.sent.at(-1)!).type).toBe(
            'client.recovery.get',
          ),
        );
        const request = JSON.parse(socket.sent.at(-1)!);
        await act(async () =>
          socket.receive({
            type: 'engine.recovery.response',
            requestId: request.id,
            sessionId: owner.sessionId,
            ...snapshot,
          }),
        );
        await waitFor(() =>
          expect(view.getByLabelText('Completed history').textContent).toBe(
            'Saved reply',
          ),
        );
        expect(view.getByLabelText('Unknown outcomes').textContent).toBe(
          'Outcome unknown',
        );
        expect(view.queryAllByText('Outcome unknown')).toHaveLength(1);
      }
      expect(socket.sent.map((raw) => JSON.parse(raw).type)).toEqual([
        'runtime.authenticate',
        'client.recovery.get',
        'client.recovery.get',
      ]);
      view.unmount();
    }
    expect(owner.callback).toHaveBeenCalledTimes(1);
  });
  it('renews above Provider while retaining the actual Orchestrator, Chart, context and outstanding text/voice correlations', async () => {
    let now = 10_000;
    const time = spyOn(Date, 'now').mockImplementation(() => now);
    try {
      const owner = await explicitIntent();
      const connector = owner.connector();
      const renew = mock(async () => ({
        sessionId: owner.sessionId,
        token: renewalGrant,
        expiresAt: 550_000,
      }));
      const renewal = connector.startRenewal(renew);
      const definition = defineVessel({
        id: 'retained',
        name: 'Retained',
        description: 'Retained Chart state',
        defaultVariant: 'summary',
        variants: {
          summary: { props: {}, minSize: { width: 1, height: 1 }, actions: [] },
        },
      });
      const instanceId = InstanceId('retained-instance');
      const initialLayout = {
        type: 'tiling' as const,
        tree: [tilingLeafToken(instanceId)],
        instances: [
          {
            instanceId,
            vesselId: VesselId('retained'),
            variant: VariantName('summary'),
          },
        ],
      };
      const m = createMaelstrom({
        vessels: [vessel(definition, () => <section>Retained</section>)],
      }).with((context) => ({
        useAdmissionContext: context.useMaelstromContext,
      }));
      let observed: ReturnType<typeof m.useAdmissionContext> | undefined;
      function Status() {
        observed = m.useAdmissionContext();
        return <output>{m.useMaelstrom().connectionStatus}</output>;
      }
      const tree = () => (
        <m.Provider
          connector={connector}
          sessionId={owner.sessionId}
          initialLayout={initialLayout}
        >
          <Status />
        </m.Provider>
      );
      const view = render(tree());
      await waitFor(() => expect(AdmissionSocket.instances).toHaveLength(1));
      const socket = lastSocket();
      await act(async () => {
        await openAndReady(
          socket,
          ready(owner.sessionId, owner.authority.expiresAt),
        );
      });
      await waitFor(() =>
        expect(view.getByRole('status').textContent).toBe('connected'),
      );
      const context = observed!;
      const orchestrator = context.orchestrator;
      const chart = orchestrator.chartManager;
      const chartState = chart.store.state;
      const structuralState = orchestrator.getStructuralSnapshot();
      expect(JSON.stringify(structuralState)).toContain('retained-instance');
      const chartResult = orchestrator.processIntent('show typed intent');
      const history = connector.getHistory(SessionId(owner.sessionId));
      const text = orchestrator.sendMessage('typed input', { source: 'text' });
      const voice = orchestrator.sendMessage('spoken input', {
        source: 'voice',
      });
      await waitFor(() =>
        expect(
          socket.sent.filter(
            (raw) => JSON.parse(raw).type === 'client.agent.input',
          ),
        ).toHaveLength(2),
      );
      const requests = socket.sent.map((raw) => JSON.parse(raw));
      const chartRequest = requests.find(
        (frame) => frame.type === 'chart_request',
      );
      const historyRequest = requests.find(
        (frame) => frame.type === 'client.history.get',
      );
      expect(chartRequest).toBeDefined();
      expect(historyRequest).toBeDefined();
      now = 250_000;
      await act(async () => {
        renewal.resume();
      });
      await waitFor(() =>
        expect(
          socket.sent.filter(
            (raw) => JSON.parse(raw).type === 'runtime.token.replace',
          ),
        ).toHaveLength(1),
      );
      const replacement = JSON.parse(socket.sent.at(-1)!);
      await act(async () => {
        socket.receive({
          type: 'runtime.token.replaced',
          protocol: 'session-jwt-v2',
          projectId: 'project-1',
          sessionId: owner.sessionId,
          lifecycleGeneration: 1,
          connectionId: 'connection-1',
          exchangeId: replacement.exchangeId,
          replacementId: replacement.replacementId,
          bindingRevision: 2,
          tokenGeneration: 2,
          expiresAt: 550_000,
        });
        view.rerender(tree());
        window.dispatchEvent(new window.Event('pageshow'));
      });
      expect(connector.ready).toMatchObject({
        expiresAt: 550_000,
        bindingRevision: 2,
      });
      expect(observed).toBe(context);
      expect(observed!.orchestrator).toBe(orchestrator);
      expect(orchestrator.chartManager).toBe(chart);
      expect(chart.store.state).toBe(chartState);
      expect(orchestrator.getStructuralSnapshot()).toEqual(structuralState);
      expect(AdmissionSocket.instances).toHaveLength(1);
      expect(socket.closeCodes).toHaveLength(0);
      expect(owner.callback).toHaveBeenCalledTimes(1);
      expect(renew).toHaveBeenCalledTimes(1);
      expect(renew).toHaveBeenCalledWith({
        operation: 'renew',
        sessionId: owner.sessionId,
      });
      await act(async () => {
        socket.receive(
          HistoryResponseMessage({
            requestId: MessageId(historyRequest.id),
            entries: [],
          }),
        );
        socket.receive(
          MaelstromResponseMessage({
            requestId: MessageId(chartRequest.id),
            sessionId: SessionId(owner.sessionId),
            response: {
              type: 'maelstrom_response',
              requestId: MessageId(chartRequest.id),
              userMessage: 'done',
              rationale: '',
              executionPlan: [],
              layout: { type: 'tiling', tree: [], instances: [] },
            },
          }),
        );
        for (const [index, submitted] of [text, voice].entries()) {
          const runId = RunId(`run-${index}`);
          socket.receive(
            AgentEventMessage({
              sessionId: SessionId(owner.sessionId),
              event: agentAcceptedEvent(submitted.inputId, runId),
            }),
          );
          socket.receive(
            AgentEventMessage({
              sessionId: SessionId(owner.sessionId),
              event: agentFinishedEvent(runId),
            }),
          );
        }
      });
      expect(await history).toEqual([]);
      expect((await chartResult).userMessage).toBe('done');
      expect((await text.result).status).toBe('finished');
      expect((await voice.result).status).toBe('finished');
      expect(
        socket.sent.filter((raw) => JSON.parse(raw).type === 'chart_request'),
      ).toHaveLength(1);
      expect(
        socket.sent.filter(
          (raw) => JSON.parse(raw).type === 'client.agent.input',
        ),
      ).toHaveLength(2);
      renewal.stop();
    } finally {
      time.mockRestore();
    }
  });
  it('clears only admission failure after automatic recovery and genuine remount without another token intent', async () => {
    const clock = FakeTimers.install({
      toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'],
    });
    const owner = await explicitIntent();
    const m = createMaelstrom({ vessels: [] });
    const connector = owner.connector();
    function AdmissionStatus({ clearError }: { clearError: () => void }) {
      const status = m.useMaelstrom((state) => state.connectionStatus);
      useEffect(() => {
        if (status === 'connected') clearError();
      }, [status, clearError]);
      return <span>{status}</span>;
    }
    function Application() {
      const [visible, setVisible] = useState(true);
      const [preparationFailure, setPreparationFailure] = useState<
        string | null
      >(null);
      const [admissionFailure, setAdmissionFailure] = useState<string | null>(
        null,
      );
      return (
        <>
          <button type="button" onClick={() => setVisible((value) => !value)}>
            Toggle view
          </button>
          <button
            type="button"
            onClick={() => setPreparationFailure('Preparation failure')}
          >
            Fail separate preparation
          </button>
          {preparationFailure && <p>{preparationFailure}</p>}
          {admissionFailure && <p>{admissionFailure}</p>}
          {visible && (
            <m.Provider
              connector={connector}
              sessionId={owner.sessionId}
              onError={() =>
                setAdmissionFailure('Session admission unavailable.')
              }
            >
              <AdmissionStatus clearError={() => setAdmissionFailure(null)} />
            </m.Provider>
          )}
        </>
      );
    }
    try {
      const view = render(<Application />);
      await act(async () => {
        await clock.tickAsync(50_000);
      });
      expect(AdmissionSocket.instances).toHaveLength(5);
      expect(view.getByText('Session admission unavailable.')).toBeDefined();
      expect(view.getByText('error')).toBeDefined();
      // Stop immediately when the half-open probe has a socket, before its deadline.
      while (AdmissionSocket.instances.length === 5) {
        await act(async () => {
          await clock.tickAsync(1_000);
        });
      }
      fireEvent.click(view.getByText('Fail separate preparation'));
      await act(async () => {
        await openAndReady(
          lastSocket(),
          ready(owner.sessionId, owner.authority.expiresAt),
        );
      });
      expect(view.queryByText('Session admission unavailable.')).toBeNull();
      expect(view.getByText('Preparation failure')).toBeDefined();
      expect(view.getByText('connected')).toBeDefined();
      expect(owner.callback).toHaveBeenCalledTimes(1);
      fireEvent.click(view.getByText('Toggle view'));
      await act(async () => {});
      expect(view.queryByText('connected')).toBeNull();
      fireEvent.click(view.getByText('Toggle view'));
      await act(async () => {});
      expect(AdmissionSocket.instances).toHaveLength(7);
      await act(async () => {
        await openAndReady(
          lastSocket(),
          ready(owner.sessionId, owner.authority.expiresAt, 'connection-2'),
        );
      });
      expect(view.getByText('connected')).toBeDefined();
      expect(view.getByText('Preparation failure')).toBeDefined();
      expect(view.queryByText('Session admission unavailable.')).toBeNull();
      expect(owner.callback).toHaveBeenCalledTimes(1);
    } finally {
      cleanup();
      await act(async () => {
        await connector.disconnect();
      });
      clock.uninstall();
    }
  });

  it('lets an explicit action display synchronous preparation failure without calling the backend', async () => {
    const callback = mock(async () => ({
      sessionId: '',
      token: initialGrant,
      expiresAt: Date.now() + 300_000,
    }));
    function Application() {
      const prepared = useRef<ReturnType<typeof prepareSessionToken> | null>(
        null,
      );
      const [failure, setFailure] = useState<string | null>(null);
      async function createExplicitly() {
        if (prepared.current) return;
        try {
          const intent = prepareSessionToken(
            { operation: 'create', sessionId: '' },
            callback,
          );
          prepared.current = intent;
          await intent;
        } catch {
          setFailure(
            'Explicit session creation did not produce usable authority.',
          );
        }
      }
      return (
        <>
          <button type="button" onClick={createExplicitly}>
            Create explicitly
          </button>
          {failure && <p role="alert">{failure}</p>}
        </>
      );
    }
    const view = render(<Application />);
    fireEvent.click(view.getByText('Create explicitly'));
    await waitFor(() =>
      expect(view.getByRole('alert').textContent).toBe(
        'Explicit session creation did not produce usable authority.',
      ),
    );
    expect(callback).not.toHaveBeenCalled();
    expect(AdmissionSocket.instances).toHaveLength(0);
  });

  it('requires native public project configuration before explicit preparation or dialing', async () => {
    const sessionHolder = await createSessionHolder();
    const callback = mock(async () => ({
      sessionId: 'caller-session',
      token: initialGrant,
      expiresAt: Date.now() + 300_000,
    }));
    function Application({
      projectId,
      runtimeUrl = 'wss://runtime.example/connect',
    }: {
      projectId?: string;
      runtimeUrl?: string;
    }) {
      const prepared = useRef<ReturnType<typeof prepareSessionToken> | null>(
        null,
      );
      const preparing = useRef(false);
      const [connected, setConnected] = useState(false);
      const [failure, setFailure] = useState<string | null>(null);
      async function createExplicitly() {
        if (connected || preparing.current) return;
        preparing.current = true;
        setFailure(null);
        try {
          if (
            typeof projectId !== 'string' ||
            projectId.trim().length === 0 ||
            projectId.length > 256
          )
            throw new Error('Public Cloud project configuration is required.');
          const intent =
            prepared.current ??
            prepareSessionToken(
              { operation: 'create', sessionId: 'caller-session' },
              callback,
            );
          prepared.current = intent;
          const authority = await intent;
          connectors.push(
            new CloudConnector({
              url: runtimeUrl,
              projectId,
              sessionId: 'caller-session',
              sessionToken: authority,
              sessionHolder,
            }),
          );
          setConnected(true);
        } catch {
          setFailure(
            'Explicit session creation did not produce usable authority.',
          );
        } finally {
          preparing.current = false;
        }
      }
      return (
        <>
          <button type="button" onClick={createExplicitly}>
            Create native session
          </button>
          {connected && <p role="status">prepared</p>}
          {failure && <p role="alert">{failure}</p>}
        </>
      );
    }
    const view = render(<Application />);
    fireEvent.click(view.getByText('Create native session'));
    await waitFor(() =>
      expect(view.getByRole('alert').textContent).toBe(
        'Explicit session creation did not produce usable authority.',
      ),
    );
    expect(callback).not.toHaveBeenCalled();
    expect(AdmissionSocket.instances).toHaveLength(0);
    view.rerender(
      <Application
        projectId="project-1"
        runtimeUrl="wss://runtime.example/connect?invalid=query"
      />,
    );
    fireEvent.click(view.getByText('Create native session'));
    await waitFor(() => expect(callback).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(view.getByRole('alert')).toBeDefined());
    view.rerender(<Application projectId="project-1" />);
    fireEvent.click(view.getByText('Create native session'));
    await waitFor(() =>
      expect(view.getByRole('status').textContent).toBe('prepared'),
    );
    expect(view.queryByRole('alert')).toBeNull();
    expect(callback).toHaveBeenCalledTimes(1);
    expect(connectors).toHaveLength(1);
    expect(AdmissionSocket.instances).toHaveLength(0);
  });

  it('rejects a missing caller ID before exposing a generated-ID Cloud owner', async () => {
    const owner = await explicitIntent();
    const m = createMaelstrom({ vessels: [] });
    const onError = mock();
    const view = render(
      <m.Provider connector={owner.connector()} onError={onError}>
        <span>admission owner</span>
      </m.Provider>,
    );
    await waitFor(() => expect(onError).toHaveBeenCalled());
    expect(onError.mock.calls[0]?.[0].message).toBe(
      'CloudConnector requires an explicit sessionId.',
    );
    expect(view.queryByText('admission owner')).toBeNull();
    expect(AdmissionSocket.instances).toHaveLength(0);
    expect(owner.callback).toHaveBeenCalledTimes(1);
  });

  it('reports once per continuous refused Cloud selection despite error-driven fresh connectors', async () => {
    const owner = await explicitIntent();
    const disconnect = mock(async () => {});
    const generic = createTestConnector({ disconnect });
    const m = createMaelstrom({ vessels: [] });
    const errors: Error[] = [];
    const never = new Promise<void>(() => {});
    const suspended = mock(() => {});
    function Pending({ active }: { active: boolean }) {
      if (active) {
        suspended();
        throw never;
      }
      return null;
    }
    function Application() {
      const [selection, setSelection] = useState<
        'generic' | 'cloud' | 'suspended'
      >('generic');
      const [, setError] = useState<Error>();
      return (
        <>
          <button type="button" onClick={() => setSelection('cloud')}>
            refuse
          </button>
          <button type="button" onClick={() => setSelection('generic')}>
            commit
          </button>
          <button
            type="button"
            onClick={() => startTransition(() => setSelection('suspended'))}
          >
            suspend
          </button>
          <Suspense fallback={<p>pending</p>}>
            <m.Provider
              connector={selection === 'cloud' ? owner.connector() : generic}
              onError={(error) => {
                errors.push(error);
                if (errors.length < 5) setError(error);
              }}
            >
              <Status />
              <Pending active={selection === 'suspended'} />
            </m.Provider>
          </Suspense>
        </>
      );
    }
    function Status() {
      return <output>{m.useMaelstrom().connectionStatus}</output>;
    }
    const view = render(<Application />);
    await waitFor(() =>
      expect(view.getByRole('status').textContent).toBe('connected'),
    );
    fireEvent.click(view.getByText('refuse'));
    await waitFor(() => expect(errors).toHaveLength(1));
    expect(disconnect).not.toHaveBeenCalled();
    expect(AdmissionSocket.instances).toHaveLength(0);
    fireEvent.click(view.getByText('suspend'));
    await waitFor(() => expect(suspended).toHaveBeenCalled());
    fireEvent.click(view.getByText('refuse'));
    expect(errors).toHaveLength(1);
    fireEvent.click(view.getByText('commit'));
    fireEvent.click(view.getByText('refuse'));
    await waitFor(() => expect(errors).toHaveLength(2));
    expect(disconnect).not.toHaveBeenCalled();
  });

  it('rejects a Cloud swap without disposing the generic auto-ID owner', async () => {
    const owner = await explicitIntent();
    const disconnect = mock(async () => {});
    const generic = createTestConnector({ disconnect });
    const m = createMaelstrom({ vessels: [] });
    const onError = mock();
    function Status() {
      return <output>{m.useMaelstrom().connectionStatus}</output>;
    }
    const view = render(
      <m.Provider connector={generic} onError={onError}>
        <Status />
      </m.Provider>,
    );
    await waitFor(() =>
      expect(view.getByRole('status').textContent).toBe('connected'),
    );
    view.rerender(
      <m.Provider connector={owner.connector()} onError={onError}>
        <Status />
      </m.Provider>,
    );
    await waitFor(() => expect(onError).toHaveBeenCalled());
    expect(onError.mock.calls[0]?.[0].message).toBe(
      'CloudConnector requires an explicit sessionId.',
    );
    expect(disconnect).not.toHaveBeenCalled();
    expect(view.getByRole('status').textContent).toBe('connected');
    expect(AdmissionSocket.instances).toHaveLength(0);
    expect(owner.callback).toHaveBeenCalledTimes(1);
  });

  it('retains the committed owner and public extension connector after interrupting a suspended swap with a refused Cloud swap', async () => {
    const owner = await explicitIntent();
    const cloud = owner.connector();
    const disconnectA = mock(async () => {});
    const connectB = mock(async () => {});
    const a = createTestConnector({ disconnect: disconnectA });
    const b = createTestConnector({ connect: connectB });
    const onError = mock();
    const suspended = mock(() => {});
    const never = new Promise<void>(() => {});
    const m = createMaelstrom({ vessels: [] }).with((context) => ({
      useAdmissionContext: context.useMaelstromContext,
    }));
    function Probe() {
      const context = m.useAdmissionContext();
      return (
        <output>
          {context.connector === a
            ? 'A'
            : context.connector === b
              ? 'B'
              : 'Cloud'}
          :{m.useMaelstrom().connectionStatus}
        </output>
      );
    }
    function Pending({ suspend }: { suspend: boolean }) {
      if (suspend) {
        suspended();
        throw never;
      }
      return null;
    }
    function Application() {
      const [selection, setSelection] = useState<
        'A' | 'B' | 'B-ready' | 'Cloud'
      >('A');
      return (
        <>
          <button
            type="button"
            onClick={() => startTransition(() => setSelection('B'))}
          >
            Suspend B
          </button>
          <button type="button" onClick={() => setSelection('Cloud')}>
            Refuse Cloud
          </button>
          <button type="button" onClick={() => setSelection('B-ready')}>
            Commit B
          </button>
          <Suspense fallback={<p>Pending replacement</p>}>
            <m.Provider
              connector={
                selection === 'Cloud' ? cloud : selection === 'A' ? a : b
              }
              onError={onError}
            >
              <Probe />
              <Pending suspend={selection === 'B'} />
            </m.Provider>
          </Suspense>
        </>
      );
    }
    const view = render(<Application />);
    await waitFor(() =>
      expect(view.getByRole('status').textContent).toBe('A:connected'),
    );
    fireEvent.click(view.getByText('Suspend B'));
    await waitFor(() => expect(suspended).toHaveBeenCalled());
    expect(view.getByRole('status').textContent).toBe('A:connected');
    expect(connectB).not.toHaveBeenCalled();
    expect(disconnectA).not.toHaveBeenCalled();
    fireEvent.click(view.getByText('Refuse Cloud'));
    await waitFor(() => expect(onError).toHaveBeenCalled());
    expect(onError.mock.calls.at(-1)?.[0].message).toBe(
      'CloudConnector requires an explicit sessionId.',
    );
    expect(disconnectA).not.toHaveBeenCalled();
    expect(connectB).not.toHaveBeenCalled();
    expect(AdmissionSocket.instances).toHaveLength(0);
    expect(owner.callback).toHaveBeenCalledTimes(1);
    expect(view.getByRole('status').textContent).toBe('A:connected');

    fireEvent.click(view.getByText('Commit B'));
    await waitFor(() =>
      expect(view.getByRole('status').textContent).toBe('B:connected'),
    );
    expect(disconnectA).toHaveBeenCalledTimes(1);
    expect(connectB).toHaveBeenCalledTimes(1);
    fireEvent.click(view.getByText('Refuse Cloud'));
    expect(view.getByRole('status').textContent).toBe('B:connected');
    expect(connectB).toHaveBeenCalledTimes(1);
    expect(AdmissionSocket.instances).toHaveLength(0);
    expect(owner.callback).toHaveBeenCalledTimes(1);
  });

  it('does not accept a later ID prop as the original caller identity for a Cloud swap', async () => {
    const owner = await explicitIntent();
    const disconnect = mock(async () => {});
    const generic = createTestConnector({ disconnect });
    const m = createMaelstrom({ vessels: [] });
    const onError = mock();
    function Status() {
      return <output>{m.useMaelstrom().connectionStatus}</output>;
    }
    const view = render(
      <m.Provider connector={generic} onError={onError}>
        <Status />
      </m.Provider>,
    );
    await waitFor(() =>
      expect(view.getByRole('status').textContent).toBe('connected'),
    );
    view.rerender(
      <m.Provider
        connector={owner.connector()}
        sessionId={owner.sessionId}
        onError={onError}
      >
        <Status />
      </m.Provider>,
    );
    await waitFor(() => expect(onError).toHaveBeenCalled());
    expect(disconnect).not.toHaveBeenCalled();
    expect(AdmissionSocket.instances).toHaveLength(0);
  });

  it('retains the exact explicit intent through actual StrictMode teardown/reactivation', async () => {
    const owner = await explicitIntent(' caller-session ');
    const connector = owner.connector();
    const m = createMaelstrom({ vessels: [] }).with((context) => ({
      useAdmissionContext: context.useMaelstromContext,
    }));
    function Status() {
      return (
        <output data-current={m.useAdmissionContext().connector === connector}>
          {m.useMaelstrom().connectionStatus}
        </output>
      );
    }
    const view = render(
      <StrictMode>
        <m.Provider connector={connector} sessionId={owner.sessionId}>
          <Status />
        </m.Provider>
      </StrictMode>,
    );
    await waitFor(() => expect(AdmissionSocket.instances).toHaveLength(1));
    await act(async () => lastSocket().open());
    await waitForAuthentication(lastSocket());
    expect(view.getByRole('status').getAttribute('data-current')).toBe('true');
    expect(JSON.parse(lastSocket().sent[0]!)).toMatchObject({
      type: 'runtime.authenticate',
      sessionId: owner.sessionId,
    });
    expect(view.getByRole('status').textContent).not.toBe('connected');
    await waitForAuthentication(lastSocket());
    await act(async () =>
      lastSocket().receive(ready(owner.sessionId, owner.authority.expiresAt)),
    );
    await waitFor(() =>
      expect(view.getByRole('status').textContent).toBe('connected'),
    );
    expect(owner.callback).toHaveBeenCalledTimes(1);
    expect(lastSocket().sent).toHaveLength(1);
  });

  it('keeps occupied truthful after real unmount/remount with retained application authority', async () => {
    const owner = await explicitIntent();
    const connector = owner.connector();
    const m = createMaelstrom({ vessels: [] }).with((context) => ({
      useAdmissionContext: context.useMaelstromContext,
    }));
    const onError = mock();
    function Status() {
      return (
        <output data-current={m.useAdmissionContext().connector === connector}>
          {m.useMaelstrom().connectionStatus}
        </output>
      );
    }
    const tree = () => (
      <m.Provider
        connector={connector}
        sessionId={owner.sessionId}
        onError={onError}
      >
        <Status />
      </m.Provider>
    );
    const first = render(tree());
    await waitFor(() => expect(AdmissionSocket.instances).toHaveLength(1));
    const obsolete = lastSocket();
    await act(async () => {
      await openAndReady(
        obsolete,
        ready(owner.sessionId, owner.authority.expiresAt),
      );
    });
    await waitFor(() =>
      expect(first.getByRole('status').textContent).toBe('connected'),
    );
    first.unmount();
    expect(obsolete.closeCodes).toHaveLength(1);
    const next = render(tree());
    await waitFor(() => expect(AdmissionSocket.instances).toHaveLength(2));
    await act(async () => {
      lastSocket().open();
      await waitForAuthentication(lastSocket());
      obsolete.receive(
        ready(owner.sessionId, owner.authority.expiresAt, 'obsolete'),
      );
      obsolete.onclose?.({ code: 1000 });
      lastSocket().onclose?.({ code: 4409 });
    });
    await waitFor(() =>
      expect(next.getByRole('status').textContent).toBe('error'),
    );
    expect(next.getByRole('status').getAttribute('data-current')).toBe('true');
    expect(onError.mock.calls.at(-1)?.[0].code).toBe('session_occupied');
    await act(async () => {
      window.dispatchEvent(new window.Event('pageshow'));
    });
    expect(AdmissionSocket.instances).toHaveLength(2);
    expect(owner.callback).toHaveBeenCalledTimes(1);
    expect(lastSocket().sent).toHaveLength(1);
  });

  it('does not redial on rerender and retires pending history without replay on a valid connector swap', async () => {
    const owner = await explicitIntent();
    const old = owner.connector();
    const next = owner.connector();
    const m = createMaelstrom({ vessels: [] }).with((context) => ({
      useAdmissionContext: context.useMaelstromContext,
    }));
    function Status() {
      return (
        <output
          data-current={
            m.useAdmissionContext().connector === next ? 'next' : 'old'
          }
        >
          {m.useMaelstrom().connectionStatus}
        </output>
      );
    }
    const tree = (connector: CloudConnector) => (
      <m.Provider connector={connector} sessionId={owner.sessionId}>
        <Status />
      </m.Provider>
    );
    const view = render(tree(old));
    await waitFor(() => expect(AdmissionSocket.instances).toHaveLength(1));
    const obsolete = lastSocket();
    await act(async () => {
      await openAndReady(
        obsolete,
        ready(owner.sessionId, owner.authority.expiresAt),
      );
    });
    await waitFor(() =>
      expect(view.getByRole('status').textContent).toBe('connected'),
    );
    view.rerender(tree(old));
    expect(view.getByRole('status').getAttribute('data-current')).toBe('old');
    expect(AdmissionSocket.instances).toHaveLength(1);
    const history = old
      .getHistory(SessionId(owner.sessionId))
      .catch((error: unknown) => error);
    expect(obsolete.sent).toHaveLength(2);
    view.rerender(tree(next));
    await waitFor(() => expect(AdmissionSocket.instances).toHaveLength(2));
    expect(await history).toBeInstanceOf(Error);
    expect(view.getByRole('status').getAttribute('data-current')).toBe('next');
    await act(async () => {
      await openAndReady(
        lastSocket(),
        ready(owner.sessionId, owner.authority.expiresAt, 'next'),
      );
      obsolete.onclose?.({ code: 4403 });
    });
    await waitFor(() =>
      expect(view.getByRole('status').textContent).toBe('connected'),
    );
    expect(lastSocket().sent).toHaveLength(1);
    expect(owner.callback).toHaveBeenCalledTimes(1);
  });

  it('reactivates Activity with the retained promise, ignoring late ready from the disposed admission', async () => {
    const owner = await explicitIntent();
    const connector = owner.connector();
    const m = createMaelstrom({ vessels: [] }).with((context) => ({
      useAdmissionContext: context.useMaelstromContext,
    }));
    function Status() {
      return (
        <output data-current={m.useAdmissionContext().connector === connector}>
          {m.useMaelstrom().connectionStatus}
        </output>
      );
    }
    const tree = (mode: 'visible' | 'hidden') => (
      <Activity mode={mode}>
        <m.Provider connector={connector} sessionId={owner.sessionId}>
          <Status />
        </m.Provider>
      </Activity>
    );
    const view = render(tree('visible'));
    await waitFor(() => expect(AdmissionSocket.instances).toHaveLength(1));
    const obsolete = lastSocket();
    await act(async () => obsolete.open());
    view.rerender(tree('hidden'));
    await waitFor(() => expect(obsolete.closeCodes).toHaveLength(1));
    view.rerender(tree('visible'));
    await waitFor(() => expect(AdmissionSocket.instances).toHaveLength(2));
    await act(async () =>
      obsolete.receive(
        ready(owner.sessionId, owner.authority.expiresAt, 'late'),
      ),
    );
    expect(connector.ready).toBeNull();
    await act(async () => {
      await openAndReady(
        lastSocket(),
        ready(owner.sessionId, owner.authority.expiresAt, 'current'),
      );
    });
    await waitFor(() =>
      expect(view.getByRole('status').textContent).toBe('connected'),
    );
    expect(view.getByRole('status').getAttribute('data-current')).toBe('true');
    expect(connector.ready?.connectionId).toBe('current');
    expect(owner.callback).toHaveBeenCalledTimes(1);
    expect(await owner.prepared).toBe(owner.authority);
    expect(lastSocket().sent).toHaveLength(1);
  });

  it('retries only transport with the retained authority after temporary admission failure', async () => {
    const owner = await explicitIntent();
    const connector = owner.connector();
    const m = createMaelstrom({ vessels: [] });
    function Status() {
      return <output>{m.useMaelstrom().connectionStatus}</output>;
    }
    const view = render(
      <m.Provider connector={connector} sessionId={owner.sessionId}>
        <Status />
      </m.Provider>,
    );
    await waitFor(() => expect(AdmissionSocket.instances).toHaveLength(1));
    await act(async () => {
      lastSocket().open();
      lastSocket().onclose?.({ code: 1013 });
    });
    await waitFor(() => expect(AdmissionSocket.instances).toHaveLength(2), {
      timeout: 4000,
    });
    await act(async () => {
      await openAndReady(
        lastSocket(),
        ready(owner.sessionId, owner.authority.expiresAt),
      );
    });
    await waitFor(() =>
      expect(view.getByRole('status').textContent).toBe('connected'),
    );
    expect(owner.callback).toHaveBeenCalledTimes(1);
    expect(lastSocket().sent).toHaveLength(1);
  });

  it('preserves terminal denial through page restoration and real provider remount', async () => {
    const owner = await explicitIntent();
    const connector = owner.connector();
    const m = createMaelstrom({ vessels: [] });
    function Status() {
      return <output>{m.useMaelstrom().connectionStatus}</output>;
    }
    const tree = () => (
      <m.Provider connector={connector} sessionId={owner.sessionId}>
        <Status />
      </m.Provider>
    );
    const first = render(tree());
    await waitFor(() => expect(AdmissionSocket.instances).toHaveLength(1));
    await act(async () => {
      await openAndReady(
        lastSocket(),
        ready(owner.sessionId, owner.authority.expiresAt),
      );
    });
    await waitFor(() =>
      expect(first.getByRole('status').textContent).toBe('connected'),
    );
    await act(async () => {
      lastSocket().receive({
        type: 'runtime.authorization',
        protocol: 'session-jwt-v2',
        connectionId: 'connection-1',
        state: 'denied',
        reason: 'denied',
      });
      lastSocket().receive({
        type: 'runtime.authorization',
        protocol: 'session-jwt-v2',
        connectionId: 'connection-1',
        state: 'active',
        reason: 'valid',
      });
      window.dispatchEvent(new window.Event('pageshow'));
    });
    expect(connector.authorization?.state).toBe('denied');
    first.unmount();
    const next = render(tree());
    await waitFor(() =>
      expect(next.getByRole('status').textContent).toBe('error'),
    );
    expect(AdmissionSocket.instances).toHaveLength(1);
    expect(owner.callback).toHaveBeenCalledTimes(1);
  });

  it('gates expired authority immediately on restored-page protected use without a renewal', async () => {
    const owner = await explicitIntent();
    const connector = owner.connector();
    const m = createMaelstrom({ vessels: [] });
    const view = render(
      <m.Provider connector={connector} sessionId={owner.sessionId}>
        <span>owner</span>
      </m.Provider>,
    );
    await waitFor(() => expect(AdmissionSocket.instances).toHaveLength(1));
    await act(async () => {
      await openAndReady(
        lastSocket(),
        ready(owner.sessionId, owner.authority.expiresAt),
      );
    });
    expect(connector.ready?.connectionId).toBe('connection-1');
    const sent = lastSocket().sent.length;
    const now = spyOn(Date, 'now').mockReturnValue(owner.authority.expiresAt);
    try {
      await act(async () => window.dispatchEvent(new window.Event('pageshow')));
      await expect(
        connector.getHistory(SessionId(owner.sessionId)),
      ).rejects.toThrow('Session authority expired.');
      expect(lastSocket().sent).toHaveLength(sent);
      view.unmount();
      render(
        <m.Provider connector={connector} sessionId={owner.sessionId}>
          <span>remounted</span>
        </m.Provider>,
      );
      await act(async () => {});
      expect(AdmissionSocket.instances).toHaveLength(1);
      expect(owner.callback).toHaveBeenCalledTimes(1);
    } finally {
      now.mockRestore();
    }
  });

  it('never dials for a supplied ID that differs from the retained authority', async () => {
    const owner = await explicitIntent();
    const m = createMaelstrom({ vessels: [] });
    const onError = mock();
    render(
      <m.Provider
        connector={owner.connector()}
        sessionId="different-session"
        onError={onError}
      >
        <span>owner</span>
      </m.Provider>,
    );
    await waitFor(() => expect(onError).toHaveBeenCalled());
    expect(onError.mock.calls[0]?.[0].code).toBe('invalid_request');
    expect(AdmissionSocket.instances).toHaveLength(0);
    expect(owner.callback).toHaveBeenCalledTimes(1);
  });

  it('does not attach a delayed ready arriving at token expiry', async () => {
    const owner = await explicitIntent();
    const connector = owner.connector();
    const m = createMaelstrom({ vessels: [] });
    const onError = mock();
    render(
      <m.Provider
        connector={connector}
        sessionId={owner.sessionId}
        onError={onError}
      >
        <span>owner</span>
      </m.Provider>,
    );
    await waitFor(() => expect(AdmissionSocket.instances).toHaveLength(1));
    await act(async () => lastSocket().open());
    await waitForAuthentication(lastSocket());
    const now = spyOn(Date, 'now').mockReturnValue(owner.authority.expiresAt);
    try {
      await act(async () =>
        lastSocket().receive(ready(owner.sessionId, owner.authority.expiresAt)),
      );
      await waitFor(() => expect(onError).toHaveBeenCalled());
      expect(connector.ready).toBeNull();
      expect(AdmissionSocket.instances).toHaveLength(1);
      expect(owner.callback).toHaveBeenCalledTimes(1);
    } finally {
      now.mockRestore();
    }
  });

  it('does not replay history or refresh authority on pageshow while the admitted socket is paused', async () => {
    const owner = await explicitIntent();
    const connector = owner.connector();
    const m = createMaelstrom({ vessels: [] });
    render(
      <m.Provider connector={connector} sessionId={owner.sessionId}>
        <span>owner</span>
      </m.Provider>,
    );
    await waitFor(() => expect(AdmissionSocket.instances).toHaveLength(1));
    await act(async () => {
      await openAndReady(
        lastSocket(),
        ready(owner.sessionId, owner.authority.expiresAt),
      );
    });
    const history = connector
      .getHistory(SessionId(owner.sessionId))
      .catch((error: unknown) => error);
    await act(async () => {
      lastSocket().receive({
        type: 'runtime.authorization',
        protocol: 'session-jwt-v2',
        connectionId: 'connection-1',
        state: 'paused',
        reason: 'authority_unavailable',
      });
      window.dispatchEvent(new window.Event('pageshow'));
    });
    expect(await history).toBeInstanceOf(Error);
    await expect(
      connector.getHistory(SessionId(owner.sessionId)),
    ).rejects.toThrow('Session authority paused.');
    expect(lastSocket().closeCodes).toHaveLength(0);
    expect(connector.ready?.connectionId).toBe('connection-1');
    await act(async () =>
      lastSocket().receive({
        type: 'runtime.authorization',
        protocol: 'session-jwt-v2',
        connectionId: 'connection-1',
        state: 'active',
        reason: 'valid',
      }),
    );
    expect(lastSocket().sent).toHaveLength(2);
    expect(owner.callback).toHaveBeenCalledTimes(1);
  });

  it('retains a wrong-ID preparation failure without attaching authority; an app with no retained intent stays idle', async () => {
    const callback = mock(async () => ({
      sessionId: 'wrong',
      token: initialGrant,
      expiresAt: Date.now() + 300_000,
    }));
    const retained = prepareSessionToken(
      { operation: 'create', sessionId: 'caller-session' },
      callback,
    );
    await expect(retained).rejects.toMatchObject({ code: 'outcome_unknown' });
    await expect(retained).rejects.toMatchObject({ code: 'outcome_unknown' });
    function ReloadedApplication() {
      return <button type="button">Explicit create required</button>;
    }
    render(<ReloadedApplication />);
    await act(async () => window.dispatchEvent(new window.Event('pageshow')));
    expect(AdmissionSocket.instances).toHaveLength(0);
    expect(callback).toHaveBeenCalledTimes(1);
  });
});
