import {
  cleanupElevenLabsAgent,
  ElevenLabsSetupError,
  setupElevenLabsAgent,
} from '@maelstrom-co/realtime-elevenlabs';
import {
  synthesizeSpeech,
  type SpeechTransport,
} from '@maelstrom-co/speech-elevenlabs';
import { useStore } from '@tanstack/react-store';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { isElevenLabsLocalTestingAvailable } from '../lib/elevenlabs-local-testing';
import {
  createElevenLabsTTDTransport,
  SpeechFailure,
} from '../lib/elevenlabs-ttd-transport';
import { createPCMPlayback, type PCMPlayback } from '../lib/pcm-playback';
import {
  clearElevenLabsAgentId,
  clearElevenLabsApiKey,
  playgroundKeyStore,
  setElevenLabsAgentId,
  setElevenLabsApiKey,
  setElevenLabsVoiceId,
  setPlaygroundKey,
} from '../lib/playground-key-store';
import {
  releaseSpeechAdmission,
  reserveSpeechAdmission,
  speechAdmissionStore,
  type SpeechAdmissionOwner,
} from '../lib/speech-admission';
import { selectVoiceProvider } from '../lib/voice-provider';
import { KeyDrawer } from './key-drawer';

interface ElevenLabsSetup {
  readonly openAIApiKey: string | null;
  readonly apiKey: string | null;
  readonly agentId: string | null;
  readonly voiceId: string | null;
}

function sameSetup(left: ElevenLabsSetup, right: ElevenLabsSetup): boolean {
  return (
    left.openAIApiKey === right.openAIApiKey &&
    left.apiKey === right.apiKey &&
    left.agentId === right.agentId &&
    left.voiceId === right.voiceId
  );
}

interface StandaloneSpeechProps {
  readonly disconnectConversation: () => Promise<void>;
  readonly testTransport?: SpeechTransport;
  readonly onOpenAIApiKeySave?: (apiKey: string) => void;
  readonly onConversationSetupSaved?: () => void;
  readonly createAudioContext?: () => AudioContext;
  readonly embedded?: boolean;
  readonly requestConversationSetup?: number;
  readonly requestSpeechPanel?: boolean;
  readonly onSpeechSetupSaved?: () => void;
  readonly setupReceiptRef?: { current: object | null };
  readonly setupGenerationRef?: { current: number };
  readonly onSpeechPanelRequestHandled?: () => void;
  readonly onSpeechPanelClosed?: () => void;
  readonly cleanupMessage?: string;
  readonly setCleanupMessage?: (message: string) => void;
}

/** Standalone synthesis UI, available only from a local development loopback origin. */
export function StandaloneSpeech({
  disconnectConversation,
  testTransport,
  onOpenAIApiKeySave,
  onConversationSetupSaved,
  createAudioContext = () => new AudioContext(),
  embedded = false,
  requestConversationSetup = 0,
  requestSpeechPanel = false,
  onSpeechSetupSaved,
  setupReceiptRef,
  setupGenerationRef,
  onSpeechPanelRequestHandled,
  onSpeechPanelClosed,
  cleanupMessage: sharedCleanupMessage,
  setCleanupMessage: setSharedCleanupMessage,
}: StandaloneSpeechProps) {
  const openAIApiKey = useStore(playgroundKeyStore, (state) => state.apiKey);
  const apiKey = useStore(
    playgroundKeyStore,
    (state) => state.elevenLabsApiKey,
  );
  const agentId = useStore(
    playgroundKeyStore,
    (state) => state.elevenLabsAgentId,
  );
  const voiceId = useStore(
    playgroundKeyStore,
    (state) => state.elevenLabsVoiceId,
  );
  const setup: ElevenLabsSetup = { openAIApiKey, apiKey, agentId, voiceId };
  const [localTestingAvailable, setLocalTestingAvailable] = useState(false);
  const [selected, setSelected] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerPurpose, setDrawerPurpose] = useState<
    'select' | 'manage' | 'tts'
  >('select');
  const [text, setText] = useState('');
  const [model, setModel] = useState<'eleven_v4' | 'eleven_v4_turbo'>(
    'eleven_v4',
  );
  const [status, setStatus] = useState('');
  const [shutdownError, setShutdownError] = useState<string | null>(null);
  const [setupError, setSetupError] = useState<string | null>(null);
  const [cleanupPending, setCleanupPending] = useState(false);
  const [localCleanupMessage, setLocalCleanupMessage] = useState('');
  const cleanupMessage = sharedCleanupMessage ?? localCleanupMessage;
  const setCleanupMessage = setSharedCleanupMessage ?? setLocalCleanupMessage;
  const localCleanupReceiptRef = useRef<object | null>(null);
  const cleanupReceiptRef = setupReceiptRef ?? localCleanupReceiptRef;
  const localSetupGenerationRef = useRef(0);
  const activeSetupGenerationRef =
    setupGenerationRef ?? localSetupGenerationRef;
  const abortRef = useRef<AbortController | null>(null);
  const playbackRef = useRef<PCMPlayback | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const generationRef = useRef(0);
  const reservationRef = useRef<SpeechAdmissionOwner | null>(null);
  const cleanupReservationRef = useRef<SpeechAdmissionOwner | null>(null);
  const storedKeyRef = useRef(setup);
  const currentSetup = useRef(setup);
  currentSetup.current = setup;
  const speechReserved = useStore(
    speechAdmissionStore,
    (admission) => admission.owner !== null,
  );

  const releaseOwner = (owner: SpeechAdmissionOwner) => {
    if (reservationRef.current !== owner) return;
    reservationRef.current = null;
    releaseSpeechAdmission(owner);
  };

  const stop = () => {
    generationRef.current += 1;
    const playback = playbackRef.current;
    playbackRef.current = null;
    if (playback) {
      playback.stop();
      audioContextRef.current = null;
    } else if (audioContextRef.current) {
      void audioContextRef.current.close().catch(() => undefined);
      audioContextRef.current = null;
    }
    abortRef.current?.abort();
    abortRef.current = null;
    const owner = reservationRef.current;
    if (owner && owner !== cleanupReservationRef.current) releaseOwner(owner);
    setStatus('Stopped. Any provider-side work may continue.');
  };

  const cleanupAgent = async () => {
    const receipt = cleanupReceiptRef.current;
    if (
      !isElevenLabsLocalTestingAvailable() ||
      !apiKey ||
      !agentId ||
      !receipt ||
      cleanupPending
    )
      return;
    const cleanupOwner = reserveSpeechAdmission();
    if (!cleanupOwner) return;
    cleanupReservationRef.current = cleanupOwner;
    reservationRef.current = cleanupOwner;
    const cleanupController = new AbortController();
    let cleanupTimeout: ReturnType<typeof setTimeout> | undefined;
    activeSetupGenerationRef.current += 1;
    const operationAgentId = agentId;
    const operationApiKey = apiKey;
    const operationVoiceId = voiceId;
    setCleanupMessage('');
    setCleanupPending(true);
    stop();
    try {
      await disconnectConversation();
      cleanupTimeout = setTimeout(() => cleanupController.abort(), 30_000);
      await cleanupElevenLabsAgent({
        apiKey,
        agentId,
        receipt,
        signal: cleanupController.signal,
      });
      const current = playgroundKeyStore.state;
      const sameSetup =
        current.elevenLabsApiKey === operationApiKey &&
        current.elevenLabsAgentId === operationAgentId &&
        current.elevenLabsVoiceId === operationVoiceId &&
        cleanupReceiptRef.current === receipt;
      if (sameSetup) {
        cleanupReceiptRef.current = null;
        clearElevenLabsAgentId();
      }
      setCleanupMessage(
        'The provisioned agent was deleted. Its three client tools remain in your ElevenLabs account.',
      );
    } catch (error) {
      if (
        error instanceof ElevenLabsSetupError &&
        error.code === 'UNKNOWN_OUTCOME' &&
        cleanupReceiptRef.current === receipt
      )
        cleanupReceiptRef.current = null;
      setCleanupMessage(
        error instanceof Error
          ? error.message
          : 'Cleanup could not be confirmed. Review the ElevenLabs account before trying again.',
      );
    } finally {
      if (cleanupTimeout !== undefined) clearTimeout(cleanupTimeout);
      cleanupReservationRef.current = null;
      releaseOwner(cleanupOwner);
      setCleanupPending(false);
    }
  };

  const speak = async () => {
    if (!isElevenLabsLocalTestingAvailable()) {
      setStatus('ElevenLabs is available only for local testing.');
      return;
    }
    if (!openAIApiKey || !apiKey || !agentId || !voiceId || !text.trim()) {
      return;
    }
    const owner = reserveSpeechAdmission();
    if (!owner) return;
    reservationRef.current = owner;
    const attempt = ++generationRef.current;
    const requestSetup = setup;
    const controller = new AbortController();
    abortRef.current = controller;
    let audioContext: AudioContext | null = null;
    let audioBytesReceived = false;
    setStatus('Ending conversation before synthesis…');
    try {
      audioContext = createAudioContext();
      audioContextRef.current = audioContext;
      const resume = audioContext.resume();
      const shutdown = disconnectConversation();
      void shutdown.catch(() => undefined);
      let resumeTimeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          resume,
          new Promise<never>((_, reject) => {
            resumeTimeout = setTimeout(
              () => reject(new Error('Audio playback did not resume.')),
              10_000,
            );
          }),
        ]);
      } finally {
        if (resumeTimeout !== undefined) clearTimeout(resumeTimeout);
      }
      await shutdown;
      if (
        generationRef.current !== attempt ||
        reservationRef.current !== owner ||
        controller.signal.aborted ||
        !sameSetup(requestSetup, currentSetup.current)
      ) {
        if (generationRef.current === attempt) {
          if (audioContextRef.current) {
            void audioContextRef.current.close().catch(() => undefined);
            audioContextRef.current = null;
          }
          abortRef.current = null;
          releaseOwner(owner);
        }
        return;
      }
      setStatus('Generating speech…');
      const transport =
        testTransport ??
        createElevenLabsTTDTransport({
          getSetup: () => {
            const current = playgroundKeyStore.state;
            const currentSetup: ElevenLabsSetup = {
              openAIApiKey: current.apiKey,
              apiKey: current.elevenLabsApiKey,
              agentId: current.elevenLabsAgentId,
              voiceId: current.elevenLabsVoiceId,
            };
            return sameSetup(requestSetup, currentSetup)
              ? {
                  openAIApiKey: currentSetup.openAIApiKey,
                  apiKey: currentSetup.apiKey,
                  agentId: currentSetup.agentId,
                  voiceId: currentSetup.voiceId,
                }
              : undefined;
          },
        });
      const stream = await synthesizeSpeech({
        text,
        model,
        voiceId,
        signal: controller.signal,
        transport,
      });
      if (
        generationRef.current !== attempt ||
        reservationRef.current !== owner ||
        abortRef.current !== controller ||
        !sameSetup(requestSetup, currentSetup.current)
      ) {
        await stream.cancel();
        return;
      }
      if (!audioContext) throw new Error('Audio playback was not initialized.');
      const observedStream = stream.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            if (chunk.byteLength > 0) audioBytesReceived = true;
            controller.enqueue(chunk);
          },
        }),
      );
      playbackRef.current = createPCMPlayback({
        stream: observedStream,
        audioContext,
        isCurrent: () =>
          generationRef.current === attempt && reservationRef.current === owner,
      });
      await playbackRef.current.done;
      if (
        generationRef.current === attempt &&
        reservationRef.current === owner &&
        abortRef.current === controller
      ) {
        audioContextRef.current = null;
        playbackRef.current = null;
        abortRef.current = null;
        setStatus('Generation complete.');
        releaseOwner(owner);
      }
    } catch (error) {
      if (
        generationRef.current === attempt &&
        reservationRef.current === owner &&
        abortRef.current === controller
      ) {
        playbackRef.current?.stop();
        playbackRef.current = null;
        if (audioContextRef.current) {
          void audioContextRef.current.close().catch(() => undefined);
          audioContextRef.current = null;
        }
        controller.abort();
        abortRef.current = null;
        const failure = error instanceof SpeechFailure ? error : null;
        const partial = failure?.audioReceived ?? audioBytesReceived;
        const partialNotice = partial
          ? ' Audio data arrived, but playback is not confirmed.'
          : '';
        if (failure?.category === 'unknown') {
          setStatus(
            `Generation failed.${partialNotice} Retry the complete request.`,
          );
        } else if (failure?.category === 'transport') {
          setStatus(
            `Connection interrupted.${partialNotice} Check connectivity, then retry the complete request.`,
          );
        } else if (failure?.category === 'stream') {
          setStatus(
            `The response stream was invalid.${partialNotice} Retry the complete request.`,
          );
        } else if (failure?.category === 'access') {
          setStatus(
            'An ElevenLabs key is required. Check the visitor-owned key, then retry.',
          );
        } else if (failure?.category === 'voice') {
          setStatus(
            'Check the configured voice and submitted text, then retry.',
          );
        } else if (failure?.category === 'setup') {
          setStatus(
            'Local testing or setup is unavailable. Check the local testing address and configuration before retrying.',
          );
        } else {
          setStatus(
            `Speech generation or playback failed.${partialNotice} Retry the complete request.`,
          );
        }
        releaseOwner(owner);
      }
    }
  };

  const stopRef = useRef(stop);
  stopRef.current = stop;
  useEffect(() => () => stopRef.current(), []);

  useEffect(() => {
    setLocalTestingAvailable(isElevenLabsLocalTestingAvailable());
  }, []);

  useEffect(() => {
    if (requestConversationSetup === 0) return;
    setDrawerPurpose('select');
    setDrawerOpen(true);
  }, [requestConversationSetup]);

  useEffect(() => {
    if (!requestSpeechPanel) return;
    setSelected(true);
    onSpeechPanelRequestHandled?.();
  }, [requestSpeechPanel, onSpeechPanelRequestHandled]);

  useEffect(() => {
    const previous = storedKeyRef.current;
    if (
      previous.openAIApiKey !== openAIApiKey ||
      previous.apiKey !== apiKey ||
      previous.agentId !== agentId ||
      previous.voiceId !== voiceId
    ) {
      stopRef.current();
      if (previous.apiKey !== apiKey) {
        void disconnectConversation().catch(() => {
          setShutdownError(
            'Voice shutdown failed. Try ending voice again before continuing.',
          );
        });
      }
      storedKeyRef.current = { openAIApiKey, apiKey, agentId, voiceId };
    }
    if (!openAIApiKey || !apiKey || !agentId || !voiceId) {
      setSelected(false);
    }
  }, [openAIApiKey, apiKey, agentId, voiceId, disconnectConversation]);

  const choose = () => {
    if (!openAIApiKey || !apiKey || !agentId || !voiceId) {
      setDrawerPurpose('tts');
      setDrawerOpen(true);
      return;
    }
    setSelected(true);
  };

  return (
    <section
      className={embedded ? 'space-y-2' : 'relative'}
      aria-label="Standalone speech synthesis"
    >
      {embedded && (
        <div className="space-y-1 border-t border-line pt-3">
          <p className="px-2 text-xs text-ink-3">ElevenLabs</p>
          <p className="px-2 text-xs text-ink-2">
            {localTestingAvailable
              ? openAIApiKey && apiKey && agentId && voiceId
                ? 'Conversation available for local testing.'
                : 'Add your OpenAI planning key, separate ElevenLabs key, and voice ID before starting conversation.'
              : 'ElevenLabs conversation and speech are unavailable in hosted mode; use a local development loopback address.'}
          </p>
          {localTestingAvailable && (
            <button
              type="button"
              className="mt-2 min-h-11 w-full rounded-lg border border-brand/40 bg-brand/15 px-3 text-sm font-medium text-ink hover:bg-brand/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
              onClick={() => {
                setDrawerPurpose('select');
                setDrawerOpen(true);
              }}
            >
              Set up ElevenLabs
            </button>
          )}
        </div>
      )}
      {!selected ? (
        embedded && !localTestingAvailable ? null : (
          <button
            type="button"
            className={
              embedded
                ? 'min-h-10 w-full rounded-lg px-2 text-left text-sm text-ink hover:bg-bg-2'
                : 'status-pill rounded-full px-3 py-1 text-xs'
            }
            onClick={choose}
          >
            {embedded ? 'ElevenLabs text-to-speech' : 'ElevenLabs Speech'}
          </button>
        )
      ) : (
        createPortal(
          <div className="surface fixed inset-x-4 top-20 z-40 mx-auto max-h-[calc(100dvh-6rem)] w-full max-w-xl space-y-3 overflow-y-auto rounded-xl p-4">
            <div className="flex items-center justify-between gap-3">
              <h2 className="font-semibold text-ink">ElevenLabs speech</h2>
              <div className="flex gap-2">
                <button
                  type="button"
                  className="btn btn-ghost text-xs"
                  onClick={() => {
                    setDrawerPurpose('manage');
                    setDrawerOpen(true);
                  }}
                >
                  Manage ElevenLabs key
                </button>
                <button
                  type="button"
                  className="btn btn-ghost text-xs"
                  onClick={() => {
                    stop();
                    setSelected(false);
                    onSpeechPanelClosed?.();
                  }}
                >
                  Close
                </button>
              </div>
            </div>
            <p className="text-sm text-ink-2">
              Synthesis sends the complete text directly to ElevenLabs. When you
              explicitly start ElevenLabs conversation, microphone audio is also
              sent directly to your configured agent; spoken requests still use
              Maelstrom's OpenAI planning path. Do not speak or submit sensitive
              information.
            </p>
            <label
              className="block text-sm text-ink-2"
              htmlFor="elevenlabs-speech-text"
            >
              Complete text
            </label>
            <textarea
              id="elevenlabs-speech-text"
              className="w-full rounded-md border bg-bg-1 p-3 text-sm text-ink"
              value={text}
              onChange={(event) => setText(event.target.value)}
              rows={4}
            />
            <label
              className="block text-sm text-ink-2"
              htmlFor="elevenlabs-speech-model"
            >
              Model
            </label>
            <select
              id="elevenlabs-speech-model"
              aria-label="Model"
              className="rounded-md border bg-bg-1 p-2 text-sm text-ink"
              value={model}
              onChange={(event) => setModel(event.target.value as typeof model)}
            >
              <option value="eleven_v4">eleven_v4</option>
              <option value="eleven_v4_turbo">eleven_v4_turbo</option>
            </select>
            <p className="text-sm text-ink-2">
              {voiceId
                ? `Visitor-selected voice: ${voiceId}`
                : 'Enter an explicitly authorized ElevenLabs voice ID.'}
            </p>
            <p role="status" className="text-sm text-ink-3">
              {!openAIApiKey || !apiKey || !agentId || !voiceId
                ? 'Enter the OpenAI planning key, separate ElevenLabs key, and voice ID to complete demo setup.'
                : 'Available for local testing only. Your complete text is sent directly to ElevenLabs; do not submit sensitive information. Provider access, account permissions, and audible output are not verified.'}
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                className="btn btn-primary"
                disabled={
                  !isElevenLabsLocalTestingAvailable() ||
                  speechReserved ||
                  !openAIApiKey ||
                  !apiKey ||
                  !agentId ||
                  !voiceId ||
                  !text.trim()
                }
                onClick={() => void speak()}
              >
                Speak
              </button>
              <button type="button" className="btn btn-ghost" onClick={stop}>
                Stop
              </button>
            </div>
            {status && (
              <p role="status" className="text-sm text-ink-3">
                {status}
              </p>
            )}
            {localTestingAvailable && agentId && (
              <div className="space-y-2 border-t border-line pt-3">
                <p className="text-xs text-ink-3">
                  Deleting the provisioned agent is permanent. Its three client
                  tools remain in your ElevenLabs account. Agents discovered
                  after a page reload have no in-memory cleanup receipt and must
                  be managed in ElevenLabs.
                </p>
                {cleanupReceiptRef.current ? (
                  <button
                    type="button"
                    className="btn btn-ghost text-xs text-pink"
                    disabled={cleanupPending || speechReserved}
                    onClick={() => void cleanupAgent()}
                  >
                    {cleanupPending
                      ? 'Deleting agent…'
                      : 'Delete provisioned agent'}
                  </button>
                ) : (
                  <p className="text-xs text-ink-3">
                    This agent was not created by this page session; use the
                    ElevenLabs dashboard to manage it.
                  </p>
                )}
              </div>
            )}
          </div>,
          document.body,
        )
      )}
      {shutdownError &&
        createPortal(
          <div
            role="status"
            className="surface fixed inset-x-4 bottom-20 z-50 mx-auto flex max-w-xl items-center justify-between gap-3 rounded-lg p-3 text-sm text-pink"
          >
            <span>{shutdownError}</span>
            <button
              type="button"
              className="shrink-0 underline"
              aria-label="Dismiss voice shutdown message"
              onClick={() => setShutdownError(null)}
            >
              Dismiss
            </button>
          </div>,
          document.body,
        )}
      {cleanupMessage &&
        createPortal(
          <p
            role="status"
            className="surface fixed inset-x-4 bottom-4 z-50 mx-auto max-w-xl rounded-lg p-3 text-sm text-ink-3"
          >
            {cleanupMessage}
          </p>,
          document.body,
        )}
      <KeyDrawer
        provider="elevenlabs"
        isOpen={drawerOpen}
        onClose={() => {
          setDrawerOpen(false);
          setSetupError(null);
          if (drawerPurpose === 'select') setSelected(false);
        }}
        onSave={(key) => {
          if (apiKey !== key) stop();
          setElevenLabsApiKey(key);
        }}
        errorMessage={setupError}
        onSaveElevenLabsSetup={async ({
          openAIApiKey: newOpenAIApiKey,
          apiKey: newApiKey,
          voiceId: newVoiceId,
          signal,
        }) => {
          const setupGeneration = ++activeSetupGenerationRef.current;
          setSetupError(null);
          if (!isElevenLabsLocalTestingAvailable()) {
            setSetupError(
              'ElevenLabs setup is available only on a local development loopback address.',
            );
            throw new Error('ElevenLabs setup is unavailable.');
          }
          const setupChanging =
            (newOpenAIApiKey && newOpenAIApiKey !== openAIApiKey) ||
            apiKey !== newApiKey ||
            voiceId !== newVoiceId;
          if (setupChanging) stop();
          let result: Awaited<ReturnType<typeof setupElevenLabsAgent>>;
          try {
            result = await setupElevenLabsAgent({
              apiKey: newApiKey,
              voiceId: newVoiceId,
              signal,
            });
          } catch (error) {
            if (
              !signal.aborted &&
              setupGeneration === activeSetupGenerationRef.current
            ) {
              setSetupError(
                error instanceof Error
                  ? error.message
                  : 'ElevenLabs setup failed. Review your key and account permissions before trying again.',
              );
            }
            throw error;
          }
          if (
            signal.aborted ||
            setupGeneration !== activeSetupGenerationRef.current
          )
            return;
          cleanupReceiptRef.current = result.receipt ?? null;
          if (
            apiKey === newApiKey &&
            (agentId !== result.agentId || voiceId !== newVoiceId)
          ) {
            void disconnectConversation().catch(() => {
              setShutdownError(
                'Voice shutdown failed. Try ending voice again before continuing.',
              );
            });
          }
          setElevenLabsApiKey(newApiKey);
          if (newOpenAIApiKey && newOpenAIApiKey !== openAIApiKey) {
            (onOpenAIApiKeySave ?? setPlaygroundKey)(newOpenAIApiKey);
          }
          setElevenLabsAgentId(result.agentId);
          setElevenLabsVoiceId(newVoiceId);
          setDrawerOpen(false);
          if (drawerPurpose === 'select') {
            selectVoiceProvider('elevenlabs');
            onConversationSetupSaved?.();
          } else if (drawerPurpose === 'tts') {
            setSelected(true);
            onSpeechSetupSaved?.();
          }
        }}
        onRemove={() => {
          activeSetupGenerationRef.current += 1;
          cleanupReceiptRef.current = null;
          stop();
          void disconnectConversation().catch(() => {
            setShutdownError(
              'Voice shutdown failed. Your ElevenLabs key was still removed.',
            );
          });
          clearElevenLabsApiKey();
          setDrawerOpen(false);
          setSelected(false);
        }}
      />
    </section>
  );
}
