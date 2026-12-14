import type {
  IntentSnapshot,
  IntentSubmission,
  RequestOutcome,
} from '@maelstrom-co/client';
import { useStore } from '@tanstack/react-store';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import {
  hasReportedFailure,
  requestProblemSummary,
} from '../lib/home-request-receipt';
import { usesBrowserKey } from '../lib/hosted-mode';
import { isInvalidKeyError } from '../lib/invalid-key-error';
import { m } from '../lib/maelstrom';
import { playgroundKeyStore } from '../lib/playground-key-store';
import { canStartDemoConversation } from '../lib/speech-admission';
import { speechAdmissionStore } from '../lib/speech-admission';
import { ActionReceiptLine } from './action-receipt-line';
import { AssistantResponse } from './assistant-response';
import { Captions } from './captions';
import { FIRST_RUN_EXAMPLES } from './first-run-hint';
import { VoiceControl } from './voice-control';
import { VoiceErrorNote } from './voice-error-note';

interface IntentInputProps {
  readonly onBlockedSubmit: () => void;
  readonly onMintError: (message: string) => void;
  readonly intent: string;
  readonly onIntentChange: (intent: string) => void;
  readonly resumeIntent: boolean;
  readonly onResumeIntentHandled: () => void;
}

export function IntentInput({
  onBlockedSubmit,
  onMintError,
  intent,
  onIntentChange,
  resumeIntent,
  onResumeIntentHandled,
}: IntentInputProps) {
  const { enqueueIntent, connectionStatus, isProcessing } = m.useMaelstrom();
  const { state: voiceState } = m.useVoice();
  const voiceActive = voiceState !== 'idle' && voiceState !== 'error';
  const browserKeyMode = usesBrowserKey();
  const apiKey = useStore(playgroundKeyStore, (state) => state.apiKey);
  const needsKey = browserKeyMode && !apiKey;
  const speechReserved = useStore(
    speechAdmissionStore,
    (state) => state.owner !== null,
  );
  const [entries, setEntries] = useState<FeedbackEntry[]>([]);
  const outcomes = m.useRequestOutcomes();
  const draftRevision = useRef(0);
  const latestSubmission = useRef<IntentSubmission | null>(null);
  const current = useRef({ intent, onIntentChange, onMintError });
  useLayoutEffect(() => {
    current.current = { intent, onIntentChange, onMintError };
  });
  const lifetime = useRef({
    active: true,
    subscriptions: new Set<() => void>(),
  });

  useEffect(() => {
    const owner = { active: true, subscriptions: new Set<() => void>() };
    lifetime.current = owner;
    setEntries([]);
    return () => {
      owner.active = false;
      for (const unsubscribe of owner.subscriptions) unsubscribe();
      owner.subscriptions.clear();
    };
  }, [enqueueIntent]);

  const changeDraft = (value: string) => {
    draftRevision.current++;
    onIntentChange(value);
  };

  const submit = (): boolean => {
    if (!intent.trim()) return false;
    if (needsKey) {
      onBlockedSubmit();
      return false;
    }
    const text = intent;
    const ticket = enqueueIntent(text);
    const owner = lifetime.current;
    latestSubmission.current = ticket;
    if (ticket.accepted) changeDraft('');
    const revision = draftRevision.current;
    const update = () => {
      if (!owner.active) return;
      setEntries((previous) =>
        trimFeedback([
          ...previous.filter((entry) => entry.ticket !== ticket),
          {
            ticket,
            text,
            snapshot: ticket.store.state,
          },
        ]),
      );
    };
    const subscription = ticket.store.subscribe(update);
    const unsubscribe = () => subscription.unsubscribe();
    owner.subscriptions.add(unsubscribe);
    update();
    void ticket.result.then((result) => {
      unsubscribe();
      owner.subscriptions.delete(unsubscribe);
      if (!owner.active) return;
      if (
        browserKeyMode &&
        (result.status === 'failed' || result.status === 'unknown') &&
        isInvalidKeyError(result.error)
      ) {
        if (
          latestSubmission.current === ticket &&
          draftRevision.current === revision &&
          !current.current.intent
        )
          current.current.onIntentChange(text);
        current.current.onMintError('Invalid API key.');
      }
    });
    return ticket.accepted;
  };

  // A refused resume stays pending and retries only when processing changes,
  // so a full queue is retried as it drains rather than in a tight loop.
  useEffect(() => {
    if (!resumeIntent || connectionStatus !== 'connected') return;
    let live = true;
    queueMicrotask(() => {
      if (!live) return;
      if (!intent.trim() || submit()) onResumeIntentHandled();
    });
    return () => {
      live = false;
    };
    // oxlint-disable-next-line react/exhaustive-deps -- Retry a refused resume only when connection or processing changes.
  }, [resumeIntent, connectionStatus, isProcessing]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    submit();
  };

  const feedback = entries
    .filter(({ snapshot }) => !voiceActive || snapshot.status !== 'applied')
    .map(
      ({ ticket, text, snapshot }) =>
        `“${text}”: ${describeIntent(snapshot, outcomes[ticket.id])}`,
    )
    .join(' · ');

  // VoiceOrb owns its own click handler internally (no onClick prop) — a
  // capture-phase admission check runs before VoiceOrb's internal connect click;
  // it still lets an active orb click disconnect the existing session.
  const handleOrbClickCapture = (e: React.MouseEvent) => {
    if (!voiceActive && !canStartDemoConversation()) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (!needsKey) return;
    e.preventDefault();
    e.stopPropagation();
    onBlockedSubmit();
  };

  return (
    <div
      className="connected-input relative border-t p-3 bg-bg-1"
      style={{ borderColor: 'var(--line)' }}
    >
      <AssistantResponse
        isProcessing={false}
        message={feedback || undefined}
        voiceActive={false}
      />
      <VoiceErrorNote />
      {/* Captions stay in footer chrome (never under main): a chart-bottom
          scrim covered vessel flash borders, and in-flow height changes here
          would fire engine chart_resize. Captions always reserves a fixed band. */}
      <Captions />
      <div className="demo-voice-band mx-auto mb-2 flex min-h-18 w-full max-w-4xl items-center justify-between gap-3 sm:min-h-12">
        <VoiceControl showOrb={false} />
        <span
          className="shrink-0 text-xs text-ink-3"
          data-testid="ai-voice-disclosure"
        >
          AI-generated voice
        </span>
      </div>
      <form onSubmit={handleSubmit} className="max-w-4xl mx-auto">
        <div className="intent-row flex items-center gap-2">
          <div
            onClickCapture={handleOrbClickCapture}
            aria-disabled={(speechReserved && !voiceActive) || needsKey}
            title={
              speechReserved && !voiceActive
                ? 'Voice is paused during speech synthesis.'
                : undefined
            }
            className={`mr-1 shrink-0 ${speechReserved && !voiceActive ? 'opacity-50' : ''}`}
          >
            <m.VoiceOrb size={44} className="voice-orb" />
          </div>
          <input
            id="demo-intent"
            name="intent"
            type="text"
            list="demo-intent-examples"
            value={intent}
            onChange={(e) => changeDraft(e.target.value)}
            placeholder="What would you like to do?"
            className="intent-pill min-w-0 flex-1 px-4 py-2.5"
          />
          <button
            type="submit"
            disabled={!intent.trim()}
            className="btn btn-primary min-h-11 shrink-0 px-4 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            Send
          </button>
        </div>
        <ActionReceiptLine />

        <datalist id="demo-intent-examples">
          {FIRST_RUN_EXAMPLES.map((suggestion) => (
            <option key={suggestion} value={suggestion} />
          ))}
        </datalist>
      </form>
    </div>
  );
}

interface FeedbackEntry {
  readonly ticket: IntentSubmission;
  readonly text: string;
  readonly snapshot: IntentSnapshot;
}

function trimFeedback(entries: FeedbackEntry[]): FeedbackEntry[] {
  const pending = entries.filter(
    ({ snapshot }) =>
      snapshot.status === 'queued' || snapshot.status === 'processing',
  );
  const terminal = entries.filter(
    ({ snapshot }) =>
      snapshot.status !== 'queued' && snapshot.status !== 'processing',
  );
  return [...terminal.slice(-6), ...pending];
}

function describeIntent(
  snapshot: IntentSnapshot,
  outcome: RequestOutcome | undefined,
): string {
  // A handler's own failure settles the request as unknown, yet the Action
  // reported what went wrong, so that report replaces the generic message.
  const problem =
    outcome &&
    (snapshot.status === 'applied' ||
      (snapshot.status === 'unknown' && hasReportedFailure(outcome)))
      ? requestProblemSummary(outcome)
      : null;
  if (problem) return problem;
  switch (snapshot.status) {
    case 'queued':
      return `Queued (#${snapshot.queuePosition})`;
    case 'processing':
      return 'Processing';
    case 'applied':
      return `Applied${snapshot.response.userMessage ? ` — ${snapshot.response.userMessage}` : ''}`;
    case 'failed':
      return `Not applied — ${snapshot.error.message}`;
    case 'unknown':
      return `Outcome unknown — ${snapshot.error.message}. Check the workspace before retrying.`;
    case 'not_submitted': {
      const reasons = {
        queue_full: 'Queue full — draft kept',
        queue_expired: 'Queue expired — not submitted',
        disconnected: 'Disconnected — not submitted',
        disposed: 'Workspace closed — not submitted',
        connector_replaced: 'Connection replaced — not submitted',
        owner_retired: 'Owner retired — not submitted',
      };
      return reasons[snapshot.reason];
    }
  }
}
