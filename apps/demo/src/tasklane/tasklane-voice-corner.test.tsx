// @vitest-environment happy-dom

import type { VoiceSessionState } from '@maelstrom-co/client';
import type { UseVoiceResult } from '@maelstrom-co/react-realtime';
import type { AdapterTurnControl } from '@maelstrom-co/realtime';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { EMPTY_VOICE_OBSERVATIONS } from '../lib/__tests__/fake-realtime-session';
import { createVoiceMuteToggleStub } from '../lib/__tests__/voice-mute-toggle-stub';
import {
  releaseSpeechAdmission,
  reserveSpeechAdmission,
} from '../lib/speech-admission';
import type { TasklaneVoiceProvider } from './voice-providers';

type TasklaneVoiceResult = UseVoiceResult<TasklaneVoiceProvider>;

let voiceResult: TasklaneVoiceResult;
const orbClick = vi.fn();

vi.doMock('./maelstrom', () => ({
  tasklaneM: {
    useVoice: () => voiceResult,
    useVoiceObservations: () => ({ snapshot: EMPTY_VOICE_OBSERVATIONS }),
    useVoiceCaptions: () => ({ user: undefined, assistant: undefined }),
    VoiceOrb: (props: { className?: string }) => (
      <button
        type="button"
        data-testid="voice-orb"
        className={props.className}
        onClick={orbClick}
      />
    ),
    HoldToTalkControl: (props: { className?: string }) => (
      <button
        type="button"
        data-testid="hold-to-talk"
        className={props.className}
      >
        Hold to talk
      </button>
    ),
    VoiceMuteToggle: createVoiceMuteToggleStub(() => voiceResult),
  },
}));

vi.doMock('../lib/voice-adapter', () => ({
  prepareBrowserOpenAIVoice: vi.fn(() => true),
}));

vi.doMock('../lib/demo-voice', () => ({
  demoVoiceSession: () => undefined,
}));

const { TasklaneVoiceCorner } = await import('./tasklane-voice-corner');

function makeVoiceResult(
  state: VoiceSessionState,
  overrides: Partial<TasklaneVoiceResult> = {},
): TasklaneVoiceResult {
  return {
    state,
    provider: 'live',
    switching: false,
    turnMode: 'automatic',
    inputMuted: false,
    setInputMuted: vi.fn(),
    ...overrides,
  } as TasklaneVoiceResult;
}

function makeTurnControl(): AdapterTurnControl {
  return {
    startTurn: vi.fn(async () => {}),
    endTurn: vi.fn(async () => {}),
  };
}

afterEach(cleanup);

describe('TasklaneVoiceCorner turn controls', () => {
  it('blocks starting a conversation while standalone speech owns admission', () => {
    const owner = reserveSpeechAdmission();
    expect(owner).not.toBeNull();
    voiceResult = makeVoiceResult('idle');
    const { getByTestId } = render(
      <TasklaneVoiceCorner needsKey={false} onRequireKey={vi.fn()} />,
    );
    fireEvent.click(getByTestId('voice-orb'));
    expect(orbClick).not.toHaveBeenCalled();
    releaseSpeechAdmission(owner!);
  });

  it('mounts the SDK hold-to-talk control and the hold mode switch', () => {
    voiceResult = makeVoiceResult('connected', {
      turnMode: 'manual',
      turnControl: { ...makeTurnControl(), setTurnMode: vi.fn(async () => {}) },
    });
    const { getByRole } = render(
      <TasklaneVoiceCorner needsKey={false} onRequireKey={vi.fn()} />,
    );
    expect(getByRole('button', { name: 'Hold to talk' })).toBeTruthy();
    expect(getByRole('switch', { name: 'Hold mode' })).toBeTruthy();
  });

  it.each([
    ['connected', 'manual', true, 'Ready'],
    ['listening', 'manual', true, 'Listening'],
    ['connected', 'manual', false, 'Listening'],
    ['connected', 'automatic', true, 'Listening'],
  ] as const)(
    'labels a %s %s session (turnControl: %s) %s',
    (state, turnMode, hasTurnControl, label) => {
      voiceResult = makeVoiceResult(state, {
        provider: 'live',
        turnMode,
        turnControl: hasTurnControl ? makeTurnControl() : undefined,
      });
      const { getByRole } = render(
        <TasklaneVoiceCorner needsKey={false} onRequireKey={vi.fn()} />,
      );
      expect(getByRole('status', { name: 'Voice status' }).textContent).toBe(
        label,
      );
    },
  );
});

describe('TasklaneVoiceCorner playback recovery', () => {
  it('shows Enable playback in place of the pill on GPT Live while playback is blocked', () => {
    const resumePlayback = vi.fn(async () => {});
    voiceResult = makeVoiceResult('connected', {
      provider: 'live',
      playbackBlocked: true,
      resumePlayback,
    });
    const { getByRole, queryByRole } = render(
      <TasklaneVoiceCorner needsKey={false} onRequireKey={vi.fn()} />,
    );
    fireEvent.click(getByRole('button', { name: 'Enable playback' }));
    expect(resumePlayback).toHaveBeenCalledTimes(1);
    expect(queryByRole('status', { name: 'Voice status' })).toBeNull();
  });

  it('keeps the status pill on OpenAI Realtime even while playback is blocked', () => {
    voiceResult = makeVoiceResult('connected', {
      provider: 'realtime',
      playbackBlocked: true,
      resumePlayback: vi.fn(async () => {}),
    });
    const { getByRole, queryByRole } = render(
      <TasklaneVoiceCorner needsKey={false} onRequireKey={vi.fn()} />,
    );
    expect(queryByRole('button', { name: 'Enable playback' })).toBeNull();
    expect(getByRole('status', { name: 'Voice status' })).toBeTruthy();
  });
});
