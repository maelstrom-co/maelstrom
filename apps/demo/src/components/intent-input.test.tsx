// @vitest-environment happy-dom

import {
  type IntentQueueOptions,
  type Orchestrator,
  WireEngineError,
} from '@maelstrom-co/client';
import { createTestConnector } from '@maelstrom-co/client/_testing';
import {
  ActionName,
  type ChartRequestMessage,
  defineVessel,
  err,
  InstanceId,
  type MaelstromResponse,
  ok,
  VariantName,
  VesselId,
} from '@maelstrom-co/protocol';
import { createMaelstrom, vessel } from '@maelstrom-co/react';
import type { SpeechTransport } from '@maelstrom-co/speech-elevenlabs';
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from '@testing-library/react';
import { StrictMode, useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { __resetClickReceiptsForTests } from '../lib/click-receipt';
import { orchestrationLegibility } from '../lib/orchestration-legibility';
import {
  clearPlaygroundKey,
  setPlaygroundKey,
} from '../lib/playground-key-store';
import {
  releaseSpeechAdmission,
  reserveSpeechAdmission,
  speechAdmissionStore,
} from '../lib/speech-admission';
import { StandaloneSpeech } from './standalone-speech';

vi.mock('@maelstrom-co/realtime-elevenlabs', () => ({
  setupElevenLabsAgent: vi.fn(async () => ({
    agentId: 'fixture-agent',
    receipt: {},
  })),
}));
vi.mock('../lib/elevenlabs-local-testing', () => ({
  isElevenLabsLocalTestingAvailable: () => true,
}));

let voiceState = 'idle';
const voiceOrbStart = vi.fn();
const speechEvents: string[] = [];
const audioSources: { onended: (() => void) | null; stopped: boolean }[] = [];
const disconnectConversation = vi.fn(async () => {});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const createSpeechAudioContext = () =>
  ({
    currentTime: 0,
    destination: {},
    resume: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    createBuffer: (_channels: number, length: number, sampleRate: number) => ({
      duration: length / sampleRate,
      getChannelData: () => new Float32Array(length),
    }),
    createBufferSource: () => {
      const source = {
        buffer: null as unknown,
        onended: null as (() => void) | null,
        stopped: false,
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(() => {
          source.stopped = true;
        }),
      };
      audioSources.push(source);
      return source;
    },
  }) as unknown as AudioContext;
const TASKS_INSTANCE = InstanceId('tasks-main');
const testTasksVessel = defineVessel({
  id: 'tasks',
  name: 'Tasks',
  description: 'Task list',
  defaultVariant: 'list',
  variants: {
    list: {
      props: {},
      minSize: { width: 1, height: 1 },
      actions: [
        { name: 'addTask', description: 'Add a task' },
        { name: 'checkTask', description: 'Check a task' },
      ],
    },
  },
});
const m = createMaelstrom({ vessels: [vessel(testTasksVessel, () => null)] })
  .with(orchestrationLegibility)
  .with((context) => ({
    useContext: context.useMaelstromContext,
  }));
vi.doMock('../lib/maelstrom', () => ({
  m: {
    ...m,
    useVoice: () => ({ state: voiceState }),
    VoiceOrb: () => (
      <button type="button" onClick={voiceOrbStart}>
        Voice
      </button>
    ),
  },
}));
vi.doMock('../lib/hosted-mode', () => ({ usesBrowserKey: () => true }));
vi.doMock('./voice-control', () => ({ VoiceControl: () => null }));
vi.doMock('./voice-error-note', () => ({ VoiceErrorNote: () => null }));
vi.doMock('./captions', () => ({ Captions: () => null }));
const { IntentInput } = await import('./intent-input');

afterEach(() => {
  cleanup();
  __resetClickReceiptsForTests();
  voiceState = 'idle';
  clearPlaygroundKey();
  voiceOrbStart.mockReset();
  speechEvents.length = 0;
  audioSources.length = 0;
  disconnectConversation.mockReset();
  disconnectConversation.mockImplementation(async () => {});
  const owner = speechAdmissionStore.state.owner;
  if (owner) releaseSpeechAdmission(owner);
  vi.useRealTimers();
});

async function setup(
  policy?: IntentQueueOptions,
  resume = false,
  strict = false,
  speechTransport?: SpeechTransport,
) {
  setPlaygroundKey('test-only-not-a-provider-key');
  const sent: ChartRequestMessage[] = [];
  const pending: Array<{
    resolve: (response: MaelstromResponse) => void;
    reject: (error: Error) => void;
  }> = [];
  const connector = createTestConnector({
    process: (request) => {
      sent.push(request);
      return new Promise((resolve, reject) =>
        pending.push({ resolve, reject }),
      );
    },
  });
  let client!: Orchestrator;
  const onMintError = vi.fn();
  const onBlockedSubmit = vi.fn();
  const onResumeIntentHandled = vi.fn();
  const onDraft = vi.fn();
  let requestResume = () => {};
  function Composer() {
    client = m.useContext().orchestrator;
    const [intent, setIntent] = useState(resume ? 'resume me' : '');
    const [resumeIntent, setResumeIntent] = useState(resume);
    requestResume = () => setResumeIntent(true);
    return (
      <>
        <IntentInput
          intent={intent}
          onIntentChange={(value) => {
            onDraft(value);
            setIntent(value);
          }}
          onMintError={onMintError}
          onBlockedSubmit={onBlockedSubmit}
          resumeIntent={resumeIntent}
          onResumeIntentHandled={() => {
            onResumeIntentHandled();
            setResumeIntent(false);
          }}
        />
        {speechTransport && (
          <StandaloneSpeech
            disconnectConversation={disconnectConversation}
            testTransport={speechTransport}
            createAudioContext={createSpeechAudioContext}
          />
        )}
      </>
    );
  }
  let view!: ReturnType<typeof render>;
  const tree = (key: string) => (
    <m.Provider key={key} connector={connector} intentQueue={policy}>
      <Composer />
    </m.Provider>
  );
  await act(async () => {
    view = render(
      strict ? <StrictMode>{tree('first')}</StrictMode> : tree('first'),
    );
  });
  const input = () => view.getByRole('combobox') as HTMLInputElement;
  const type = (text: string) =>
    fireEvent.change(input(), { target: { value: text } });
  const send = () =>
    act(async () => {
      fireEvent.click(view.getByRole('button', { name: 'Send' }));
    });
  const finish = (
    index: number,
    executionPlan: MaelstromResponse['executionPlan'] = [],
  ) =>
    pending[index].resolve({
      type: 'maelstrom_response',
      requestId: sent[index].id,
      layout: { type: 'grid', positions: [] },
      executionPlan,
      rationale: '',
      userMessage: `Reply ${index}`,
    });
  const finishWithTasks = (
    index: number,
    executionPlan: MaelstromResponse['executionPlan'],
  ) =>
    pending[index].resolve({
      type: 'maelstrom_response',
      requestId: sent[index].id,
      layout: {
        type: 'tiling',
        tree: [],
        instances: [
          {
            instanceId: TASKS_INSTANCE,
            vesselId: VesselId('tasks'),
            variant: VariantName('list'),
          },
        ],
      },
      executionPlan,
      rationale: '',
      userMessage: `Reply ${index}`,
    });
  const receipt = () =>
    view.getByTestId('action-receipt-line').textContent ?? '';
  return {
    view,
    input,
    type,
    send,
    sent,
    pending,
    finish,
    finishWithTasks,
    receipt,
    client,
    onMintError,
    onBlockedSubmit,
    onResumeIntentHandled,
    onDraft,
    tree,
    requestResume: () =>
      act(async () => {
        requestResume();
      }),
  };
}

it('serializes a VoiceOrb start racing synthesis through buffered playback retirement', async () => {
  let finishGeneration!: () => void;
  const transport: SpeechTransport = async (_request, emit) => {
    speechEvents.push('transport');
    emit({ type: 'audio', audio: new Uint8Array([0, 64]) });
    await new Promise<void>((resolve) => {
      finishGeneration = () => {
        emit({ type: 'completed' });
        resolve();
      };
    });
  };
  const shutdown = deferred<void>();
  const pendingVoiceConnect = deferred<void>();
  voiceOrbStart.mockImplementation(() => {
    speechEvents.push('connect');
    return pendingVoiceConnect.promise;
  });
  const { view } = await setup(undefined, false, false, transport);

  fireEvent.click(view.getByRole('button', { name: 'Voice' }));
  expect(speechEvents).toEqual(['connect']);
  fireEvent.click(view.getByRole('button', { name: /elevenlabs speech/i }));
  fireEvent.change(view.getByLabelText(/elevenlabs api key/i), {
    target: { value: 'visitor-key' },
  });
  fireEvent.change(view.getByLabelText(/elevenlabs voice id/i), {
    target: { value: 'visitor-voice' },
  });
  fireEvent.click(view.getByRole('button', { name: /save/i }));
  await waitFor(() => expect(view.queryByRole('dialog')).toBeNull());
  await waitFor(() => expect(disconnectConversation).toHaveBeenCalledOnce());
  disconnectConversation.mockClear();
  disconnectConversation.mockImplementationOnce(() => {
    speechEvents.push('disconnect');
    return shutdown.promise;
  });
  fireEvent.change(view.getByLabelText(/complete text/i), {
    target: { value: 'complete synthesis text' },
  });
  fireEvent.click(view.getByRole('button', { name: /speak/i }));
  expect(speechAdmissionStore.state.owner).not.toBeNull();

  fireEvent.click(view.getByRole('button', { name: 'Voice' }));
  expect(speechEvents).toEqual(['connect', 'disconnect']);
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(speechEvents).toEqual(['connect', 'disconnect']);
  shutdown.resolve();
  await waitFor(() => expect(audioSources).toHaveLength(1));
  pendingVoiceConnect.resolve();
  expect(speechEvents).toEqual(['connect', 'disconnect', 'transport']);

  fireEvent.click(view.getByRole('button', { name: 'Voice' }));
  expect(speechEvents).toEqual(['connect', 'disconnect', 'transport']);
  finishGeneration();
  await waitFor(() => expect(audioSources).toHaveLength(1));
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
  expect(speechAdmissionStore.state.owner).not.toBeNull();
  fireEvent.click(view.getByRole('button', { name: 'Voice' }));
  expect(speechEvents.at(-1)).toBe('transport');
  audioSources[0]?.onended?.();
  await waitFor(() => expect(speechAdmissionStore.state.owner).toBeNull());
  fireEvent.click(view.getByRole('button', { name: 'Voice' }));
  expect(speechEvents.at(-1)).toBe('connect');
});

it('blocks VoiceOrb start clicks while standalone speech owns the shared admission', async () => {
  const { view } = await setup();
  const owner = reserveSpeechAdmission();
  expect(owner).not.toBeNull();

  fireEvent.click(view.getByRole('button', { name: 'Voice' }));
  expect(voiceOrbStart).not.toHaveBeenCalled();

  releaseSpeechAdmission(owner!);
  fireEvent.click(view.getByRole('button', { name: 'Voice' }));
  expect(voiceOrbStart).toHaveBeenCalledOnce();
});

it('keeps typing and Send usable during a 3s resize; shows FIFO queued, processing and applied without erasing new drafts', async () => {
  vi.useFakeTimers();
  const h = await setup();
  await act(async () => {
    h.client.chartManager.setDimensions({ columns: 10, rows: 6 });
    await vi.advanceTimersByTimeAsync(350);
  });
  h.type('first typed');
  await h.send();
  expect(h.input().disabled).toBe(false);
  expect(h.input().value).toBe('');
  expect(h.view.getByRole('status').textContent).toContain(
    '“first typed”: Queued (#1)',
  );
  h.type('second typed');
  await h.send();
  h.type('new draft');
  await act(async () => {
    await vi.advanceTimersByTimeAsync(3000);
  });
  expect(h.sent).toHaveLength(1);
  await act(async () => {
    h.finish(0);
  });
  expect(h.view.getByRole('status').textContent).toContain(
    '“first typed”: Processing',
  );
  expect(h.view.getByRole('status').textContent).toContain(
    '“second typed”: Queued (#1)',
  );
  await act(async () => {
    h.finish(1);
  });
  expect(h.view.getByRole('status').textContent).toContain(
    '“first typed”: Applied — Reply 1',
  );
  expect(h.view.getByRole('status').textContent).toContain(
    '“second typed”: Processing',
  );
  await act(async () => {
    h.finish(2);
  });
  expect(h.view.getByRole('status').textContent).toContain(
    '“second typed”: Applied — Reply 2',
  );
  expect(h.input().value).toBe('new draft');
  expect(
    h.sent
      .slice(1)
      .map((request) => request.request.context.updateReasons.at(-1)),
  ).toEqual([
    { type: 'user_intent', intent: 'first typed' },
    { type: 'user_intent', intent: 'second typed' },
  ]);
});

it('shows quoted intent and status without internal ticket IDs', async () => {
  const h = await setup();
  h.type('first');
  await h.send();
  expect(h.view.getByRole('status').textContent).toBe(
    'Maelstrom“first”: Processing',
  );
  h.type('second');
  await h.send();
  expect(h.view.getByRole('status').textContent).toBe(
    'Maelstrom“first”: Processing · “second”: Queued (#1)',
  );
  await act(async () => {
    h.finish(0);
  });
  expect(h.view.getByRole('status').textContent).toBe(
    'Maelstrom“first”: Applied — Reply 0 · “second”: Processing',
  );
  await act(async () => {
    h.finish(1);
  });
});

it('retains full-queue drafts and distinguishes expiry and unknown without retries', async () => {
  vi.useFakeTimers();
  const h = await setup({
    capacity: 1,
    maxWaitMs: 2000,
    activeTimeoutMs: 4000,
  });
  h.type('active');
  await h.send();
  h.type('expires');
  await h.send();
  h.type('full draft');
  await h.send();
  expect(h.input().value).toBe('full draft');
  expect(h.view.getByRole('status').textContent).toContain(
    'Queue full — draft kept',
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
  });
  expect(h.view.getByRole('status').textContent).toContain(
    '“expires”: Queue expired — not submitted',
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
  });
  expect(h.view.getByRole('status').textContent).toContain(
    '“active”: Outcome unknown',
  );
  expect(h.view.getByRole('status').textContent).toContain(
    'Check the workspace before retrying',
  );
  expect(h.sent).toHaveLength(1);
  await act(async () => {
    h.finish(0);
  });
  expect(h.view.getByRole('status').textContent).not.toContain('Applied');
});

it('restores an untouched rejected-key draft and reopens the key drawer without replay', async () => {
  const h = await setup();
  h.type('restore me');
  await h.send();
  await act(async () => {
    h.pending[0].reject(
      new WireEngineError('401 invalid API key', 'ProviderError'),
    );
  });
  expect(h.input().value).toBe('restore me');
  expect(h.onMintError).toHaveBeenCalledExactlyOnceWith('Invalid API key.');
  expect(h.sent).toHaveLength(1);
});

it('does not restore an older failure over newer text, even if the visitor subsequently clears it', async () => {
  const h = await setup();
  h.type('old');
  await h.send();
  h.type('new');
  h.type('');
  await act(async () => {
    h.pending[0].reject(
      new WireEngineError('401 invalid API key', 'ProviderError'),
    );
  });
  expect(h.input().value).toBe('');
  expect(h.onMintError).toHaveBeenCalledOnce();
});

it('does not restore an older failed submission over a later accepted submission', async () => {
  const h = await setup();
  h.type('old');
  await h.send();
  h.type('new accepted');
  await h.send();
  await act(async () => {
    h.pending[0].reject(
      new WireEngineError('401 invalid API key', 'ProviderError'),
    );
  });
  expect(h.input().value).toBe('');
  expect(h.sent).toHaveLength(2);
  await act(async () => {
    h.finish(1);
  });
  expect(h.view.getByRole('status').textContent).toContain(
    '“new accepted”: Applied',
  );
  expect(h.view.getByRole('status').textContent).toContain(
    '“old”: Outcome unknown',
  );
});

it('fences old result callbacks across Provider remount and unmount', async () => {
  const h = await setup();
  h.type('old');
  await h.send();
  await act(async () => {
    h.view.rerender(h.tree('replacement'));
  });
  h.type('new session draft');
  h.onDraft.mockClear();
  await act(async () => {
    h.pending[0].reject(
      new WireEngineError('401 invalid API key', 'ProviderError'),
    );
  });
  expect(h.input().value).toBe('new session draft');
  expect(h.onMintError).not.toHaveBeenCalled();
  expect(h.onDraft).not.toHaveBeenCalled();
  expect(h.view.queryByRole('status')).toBeNull();
  await h.send();
  h.view.unmount();
  h.onDraft.mockClear();
  await act(async () => {
    h.pending[1].reject(
      new WireEngineError('401 invalid API key', 'ProviderError'),
    );
  });
  expect(h.onMintError).not.toHaveBeenCalled();
  expect(h.onDraft).not.toHaveBeenCalled();
});

it('keeps key gating and resumes once on connection, clearing only the admitted draft', async () => {
  const h = await setup(undefined, true);
  expect(h.onResumeIntentHandled).toHaveBeenCalledOnce();
  expect(h.sent).toHaveLength(1);
  expect(h.input().value).toBe('');
  await act(async () => {
    clearPlaygroundKey();
  });
  h.type('needs key');
  await h.send();
  expect(h.onBlockedSubmit).toHaveBeenCalledOnce();
  expect(h.input().value).toBe('needs key');
  expect(h.sent).toHaveLength(1);
});

it('keeps a resumed intent the queue refused and retries it once processing changes', async () => {
  const h = await setup({ capacity: 1 });
  h.type('active');
  await h.send();
  h.type('queued');
  await h.send();
  h.type('resume me');
  await h.requestResume();
  expect(h.onResumeIntentHandled).not.toHaveBeenCalled();
  expect(h.input().value).toBe('resume me');
  expect(h.sent).toHaveLength(1);
  await act(async () => {
    h.finish(0);
  });
  await act(async () => {
    h.finish(1);
  });
  expect(h.onResumeIntentHandled).toHaveBeenCalledOnce();
  expect(h.input().value).toBe('');
  expect(
    h.sent.map((request) => request.request.context.updateReasons.at(-1)),
  ).toEqual([
    { type: 'user_intent', intent: 'active' },
    { type: 'user_intent', intent: 'queued' },
    { type: 'user_intent', intent: 'resume me' },
  ]);
});

it('bounds completed feedback while retaining pending work', async () => {
  const h = await setup();
  for (let index = 0; index < 9; index++) {
    h.type(`request ${index}`);
    await h.send();
    await act(async () => {
      h.finish(index);
    });
  }
  expect(h.view.getByRole('status').textContent).not.toContain('“request 2”');
  expect(h.view.getByRole('status').textContent).toContain(
    '“request 3”: Applied',
  );
  expect(h.view.getByRole('status').textContent).toContain(
    '“request 8”: Applied',
  );
  h.type('active');
  await h.send();
  h.type('pending');
  await h.send();
  expect(h.view.getByRole('status').textContent).toContain(
    '“active”: Processing',
  );
  expect(h.view.getByRole('status').textContent).toContain('“pending”: Queued');
});

it('keeps queued, processing and uncertain typed work visible during voice but hides applied history', async () => {
  const h = await setup();
  h.type('success');
  await h.send();
  await act(async () => {
    h.finish(0);
  });
  expect(h.view.getByRole('status').textContent).toContain(
    '“success”: Applied',
  );
  voiceState = 'connected';
  h.type('active');
  await h.send();
  h.type('queued');
  await h.send();
  expect(h.view.getByRole('status').textContent).not.toContain('“success”');
  expect(h.view.getByRole('status').textContent).toContain(
    '“active”: Processing',
  );
  expect(h.view.getByRole('status').textContent).toContain('“queued”: Queued');
  await act(async () => {
    h.pending[1].reject(new Error('connection lost'));
  });
  expect(h.view.getByRole('status').textContent).toContain(
    '“active”: Outcome unknown',
  );
  expect(h.view.getByRole('status').textContent).toContain(
    '“queued”: Processing',
  );
  await act(async () => {
    h.finish(2);
  });
  expect(h.view.getByRole('status').textContent).not.toContain('“queued”');
});

it('does not claim applied after network completion while atomic commands are settling', async () => {
  const h = await setup();
  let settle!: () => void;
  vi.spyOn(h.client.commandProcessor, 'dispatchSettled').mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        settle = () => resolve({ status: 'applied' });
      }),
  );
  h.type('settling');
  await h.send();
  h.type('next');
  await h.send();
  await act(async () => {
    h.finish(0);
  });
  expect(h.client.requestCoordinator.isProcessing).toBe(false);
  expect(h.sent).toHaveLength(1);
  expect(h.view.getByRole('status').textContent).toContain(
    '“settling”: Processing',
  );
  expect(h.view.getByRole('status').textContent).not.toContain('Applied');
  await act(async () => {
    settle();
  });
  expect(h.sent).toHaveLength(2);
  expect(h.view.getByRole('status').textContent).toContain(
    '“settling”: Applied',
  );
});

it('keeps known refusal and full admission feedback visible during voice', async () => {
  voiceState = 'connected';
  const h = await setup({ capacity: 1 });
  vi.spyOn(h.client.commandProcessor, 'dispatchSettled').mockResolvedValueOnce({
    status: 'failed',
    error: new Error('layout refused'),
  });
  h.type('refused');
  await h.send();
  h.type('queued');
  await h.send();
  h.type('full');
  await h.send();
  expect(h.view.getByRole('status').textContent).toContain(
    'Queue full — draft kept',
  );
  await act(async () => {
    h.finish(0);
  });
  expect(h.view.getByRole('status').textContent).toContain(
    '“refused”: Not applied — layout refused',
  );
});

it('resumes exactly once through StrictMode effect replay', async () => {
  const h = await setup(undefined, true, true);
  expect(h.sent).toHaveLength(1);
  expect(h.onResumeIntentHandled).toHaveBeenCalledOnce();
  expect(h.view.getByRole('status').textContent).toContain(
    '“resume me”: Processing',
  );
  await act(async () => {
    h.finish(0);
  });
  expect(h.view.getByRole('status').textContent).toContain(
    '“resume me”: Applied',
  );
});

it('shows a factual receipt for an applied request that changed data', async () => {
  const h = await setup();
  h.client.commandProcessor.registerRunner(TASKS_INSTANCE, {
    addTask: () => ok('Added "Prepare design review" with 2 subtasks'),
  });
  h.type('add the design review task');
  await h.send();
  expect(h.receipt()).toBe('');
  await act(async () => {
    h.finishWithTasks(0, [step('addTask')]);
  });
  await waitFor(() =>
    expect(h.receipt()).toBe('✓ Added "Prepare design review" with 2 subtasks'),
  );
  expect(h.view.getByRole('status').textContent).toContain(
    '“add the design review task”: Applied — Reply 0',
  );
});

it('shows the model message and no receipt for a layout-only request', async () => {
  const h = await setup();
  h.client.commandProcessor.registerRunner(TASKS_INSTANCE, {
    checkTask: () => ok('Checked task "Ship this sprint"'),
  });
  h.type('check the sprint task');
  await h.send();
  await act(async () => {
    h.finishWithTasks(0, [step('checkTask')]);
  });
  await waitFor(() =>
    expect(h.receipt()).toBe('✓ Checked task "Ship this sprint"'),
  );
  h.type('make the calendar bigger');
  await h.send();
  await act(async () => {
    h.finish(1);
  });
  expect(h.receipt()).toBe('');
  expect(h.view.getByRole('status').textContent).toContain(
    '“make the calendar bigger”: Applied — Reply 1',
  );
});

it('replaces the model message with the failure when a handler fails', async () => {
  const h = await setup();
  h.client.commandProcessor.registerRunner(TASKS_INSTANCE, {
    checkTask: () =>
      err(
        new Error(
          'Couldn\'t find task "gym"\nNo task matches "gym". Available: none',
        ),
      ),
  });
  h.type('check off the gym task');
  await h.send();
  await act(async () => {
    h.finishWithTasks(0, [step('checkTask')]);
  });
  await waitFor(() => expect(h.receipt()).toBe('✗ Couldn\'t find task "gym"'));
  const status = h.view.getByRole('status').textContent;
  expect(status).toContain(
    '“check off the gym task”: ✗ Couldn\'t find task "gym"',
  );
  expect(status).not.toContain('Reply 0');
});

it('never reports a planned data Action that did not run as a success', async () => {
  // The skipped Action makes the framework settle the intent as unknown, so
  // the dock says so and the receipt line claims nothing.
  const h = await setup();
  h.type('add a task');
  await h.send();
  await act(async () => {
    h.finish(0, [
      {
        instanceId: InstanceId('tasks-main'),
        action: ActionName('addTask'),
        params: { title: 'Prepare design review' },
      },
    ]);
  });
  await waitFor(
    () =>
      expect(h.view.getByRole('status').textContent).not.toContain(
        'Processing',
      ),
    { timeout: 3000 },
  );
  const status = h.view.getByRole('status').textContent;
  expect(status).not.toContain('Applied');
  expect(status).toContain('“add a task”: Outcome unknown');
  expect(h.receipt()).not.toContain('✓');
});

function step(action: string): MaelstromResponse['executionPlan'][number] {
  return { instanceId: TASKS_INSTANCE, action: ActionName(action) };
}
