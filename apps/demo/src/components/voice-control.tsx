import type { VoiceSessionState } from '@maelstrom-co/client';
import { RealtimeVoiceError } from '@maelstrom-co/realtime';
import { useStore } from '@tanstack/react-store';

import { liveErrorMessage } from '../lib/live-exchange';
import { m } from '../lib/maelstrom';
import {
  speechAdmissionStore,
  startDemoConversation,
} from '../lib/speech-admission';
import { EnablePlaybackButton } from './enable-playback-button';
import { TurnModeToggle } from './turn-mode-toggle';
import { getVoiceErrorStatusLabel } from './voice-error-copy';

const STATE_LABEL: Record<VoiceSessionState, string> = {
  idle: 'Voice off',
  connecting: 'Connecting…',
  connected: 'Voice on',
  listening: 'Listening',
  thinking: 'Thinking…',
  speaking: 'Speaking…',
  error: 'Voice error',
};

const ACTIVE_STATES: ReadonlySet<VoiceSessionState> = new Set([
  'listening',
  'thinking',
  'speaking',
]);

interface VoiceControlProps {
  /**
   * Render the orb inline. The launch shell already shows a hero orb next to
   * the intent input, so it mounts this control with `showOrb={false}` to keep
   * the status label and hold-to-talk affordance without a second orb.
   */
  readonly showOrb?: boolean;
}

/**
 * Provider-agnostic voice control. The orb toggles the shared session; the
 * hold-to-talk button renders only in established manual mode when the adapter
 * exposes `turnControl`, and a hold mode switch renders while the adapter can
 * change turn mode. An active manual turn is ended before a mode change or
 * disconnect hides the control. Automatic-mode degradation shows generic
 * recovery guidance based only on diagnostic presence; the diagnostic itself
 * is never rendered or serialized. A configured greeting shows preparation
 * status until it settles, while idle, error, and active-turn labels keep
 * precedence over the preparation label.
 */
export function VoiceControl({ showOrb = true }: VoiceControlProps = {}) {
  const {
    greetingState,
    state,
    error,
    skipGreeting,
    provider,
    connect,
    disconnect,
    switching,
    turnControl,
    turnMode,
    resumePlayback,
    playbackBlocked,
  } = m.useVoice();
  const { snapshot } = m.useVoiceObservations();
  const speechReserved = useStore(
    speechAdmissionStore,
    (admission) => admission.owner !== null,
  );
  const isPreparing =
    greetingState === 'preparing' && state !== 'idle' && state !== 'error';
  let statusLabel = STATE_LABEL[state];
  if (state === 'error') {
    statusLabel = getVoiceErrorStatusLabel(error);
  } else if (
    isPreparing &&
    state !== 'connecting' &&
    !ACTIVE_STATES.has(state)
  ) {
    statusLabel = 'Preparing greeting…';
  } else if (
    (greetingState === 'settled' || greetingState === 'skipped') &&
    state === 'connected'
  ) {
    statusLabel = 'Listening';
  }
  if (provider === 'live')
    statusLabel = `${snapshot.connection} · Mic ${snapshot.media.microphone}`;
  if (speechReserved && (state === 'idle' || state === 'error'))
    statusLabel = 'Voice paused during speech synthesis';
  return (
    <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
      {showOrb && <m.VoiceOrb size={20} />}
      <div
        aria-live="polite"
        className={`flex min-w-0 items-center gap-2 text-xs font-medium ${
          state === 'error' ? 'text-red-400' : 'text-ink-2'
        }`}
        role="status"
      >
        <span className="min-w-0 truncate">{statusLabel}</span>
      </div>
      <span className="text-xs text-ink-3">
        UI:{' '}
        {snapshot.applicationWork.planning === 'active'
          ? 'planning'
          : snapshot.applicationWork.applying === 'active'
            ? 'applying'
            : snapshot.applicationWork.applying === 'unknown'
              ? 'outcome unknown'
              : 'idle'}
      </span>
      {provider === 'live' ? (
        <>
          <button
            type="button"
            className="status-pill min-h-11 rounded-full px-3 text-xs"
            disabled={
              switching ||
              ((state === 'idle' || state === 'error') && speechReserved)
            }
            onClick={() => {
              if (state === 'idle' || state === 'error') {
                startDemoConversation(connect);
                return;
              }
              void disconnect().catch(() => {});
            }}
          >
            {state === 'idle' || state === 'error'
              ? snapshot.generation === 0
                ? 'Start voice'
                : 'Reconnect'
              : 'End voice'}
          </button>
          <EnablePlaybackButton
            state={state}
            switching={switching}
            onResume={resumePlayback}
          />
          {state === 'error' && (
            <span
              role="alert"
              className="absolute bottom-full left-3 right-3 mx-auto max-w-md rounded-md border border-pink/30 bg-bg-1 px-3 py-2 text-xs text-pink"
            >
              {liveErrorMessage(
                error instanceof RealtimeVoiceError ? error.cause : error,
              )}
            </span>
          )}
        </>
      ) : provider === 'elevenlabs' ? (
        <>
          <button
            type="button"
            className="status-pill min-h-11 rounded-full px-3 text-xs"
            disabled={
              switching ||
              ((state === 'idle' || state === 'error') && speechReserved)
            }
            onClick={() => {
              if (state === 'idle' || state === 'error') {
                startDemoConversation(connect);
                return;
              }
              void disconnect().catch(() => {});
            }}
          >
            {state === 'idle' || state === 'error'
              ? snapshot.generation === 0
                ? 'Start voice'
                : 'Reconnect'
              : 'End voice'}
          </button>
          <EnablePlaybackButton
            state={state}
            switching={switching}
            onResume={resumePlayback}
            visible={playbackBlocked}
          />
        </>
      ) : null}
      {isPreparing && (
        <button
          type="button"
          onClick={skipGreeting}
          className="status-pill min-h-11 shrink-0 whitespace-nowrap rounded-full px-3 py-2 font-mono text-xs uppercase tracking-[.1em] text-ink-2 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          Skip greeting
        </button>
      )}
      <m.VoiceMuteToggle className="status-pill inline-flex min-h-11 items-center gap-1.5 rounded-full px-3 text-xs" />
      <m.HoldToTalkControl
        className="status-pill flex items-center gap-2 rounded-full px-3 py-1.5 font-mono text-xs uppercase tracking-[.1em] text-ink-2 transition-colors disabled:opacity-50 disabled:cursor-not-allowed select-none touch-none"
        guidanceClassName="min-w-0 text-xs text-amber-300"
      />
      <TurnModeToggle
        turnControl={turnControl}
        turnMode={turnMode}
        switching={switching}
        className="status-pill min-h-11 rounded-full px-3 text-xs aria-checked:text-brand-2"
      />
    </div>
  );
}
