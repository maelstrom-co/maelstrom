import { useStore } from '@tanstack/react-store';
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { playgroundKeyStore } from '../lib/playground-key-store';

export type KeyDrawerProvider = 'openai' | 'elevenlabs';

export interface KeyDrawerProps {
  readonly provider?: KeyDrawerProvider;
  readonly isOpen: boolean;
  readonly onClose: () => void;
  readonly onSave: (apiKey: string) => void;
  readonly elevenLabsPurpose?: 'conversation' | 'speech';
  readonly onSaveElevenLabsSetup?: (setup: {
    readonly purpose: 'conversation' | 'speech';
    readonly openAIApiKey?: string;
    readonly apiKey: string;
    readonly voiceId: string;
    readonly signal: AbortSignal;
  }) => Promise<void>;
  readonly onRemove?: () => void;
  readonly errorMessage?: string | null;
}

// OpenAI's floor protects its server hello-frame redaction boundary. ElevenLabs
// keys go directly to the vendor and do not share that protocol constraint.
const MIN_OPENAI_KEY_LENGTH = 20;

function RunLocallyLink() {
  return (
    <a
      href="https://github.com/maelstrom-co/maelstrom/blob/main/README.md"
      target="_blank"
      rel="noreferrer noopener"
      className="text-sm text-ink-3 underline"
    >
      run it locally instead
    </a>
  );
}

/**
 * BYOK key entry drawer for hosted deployments and localhost without a
 * server-side OpenAI key. The key stays in browser memory for this page
 * session and is never rendered back into the input after use.
 */
export function KeyDrawer({
  provider = 'openai',
  isOpen,
  onClose,
  onSave,
  onSaveElevenLabsSetup,
  elevenLabsPurpose = 'conversation',
  onRemove,
  errorMessage,
}: KeyDrawerProps) {
  const storedKeys = useStore(playgroundKeyStore, (state) => state);
  const [apiKey, setApiKey] = useState('');
  const [openAIApiKey, setOpenAIApiKey] = useState('');
  const storedVoiceId =
    provider === 'elevenlabs'
      ? elevenLabsPurpose === 'speech'
        ? (storedKeys.speechElevenLabsVoiceId ?? storedKeys.elevenLabsVoiceId)
        : storedKeys.elevenLabsVoiceId
      : null;
  const storedKey =
    provider === 'openai'
      ? storedKeys.apiKey
      : elevenLabsPurpose === 'speech'
        ? (storedKeys.speechElevenLabsApiKey ?? storedKeys.elevenLabsApiKey)
        : storedKeys.elevenLabsApiKey;
  const [voiceId, setVoiceId] = useState(storedVoiceId ?? '');
  const id = useId();
  const headingId = `${id}-heading`;
  const inputId = `${id}-input`;
  const hintId = `${id}-hint`;
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const saveControllerRef = useRef<AbortController | null>(null);
  const saveGenerationRef = useRef(0);
  const [saving, setSaving] = useState(false);

  const trimmedApiKey = apiKey.trim();
  const minimumLength = provider === 'openai' ? MIN_OPENAI_KEY_LENGTH : 1;
  const keyRequired = provider === 'openai' || !storedKey;
  const trimmedOpenAIApiKey = openAIApiKey.trim();
  const isTooShort =
    trimmedApiKey.length > 0 && trimmedApiKey.length < minimumLength;
  const isOpenAIKeyTooShort =
    elevenLabsPurpose === 'conversation' &&
    provider === 'elevenlabs' &&
    trimmedOpenAIApiKey.length > 0 &&
    trimmedOpenAIApiKey.length < MIN_OPENAI_KEY_LENGTH;
  const trimmedVoiceId = voiceId.trim();
  const elevenLabsSetupIncomplete =
    provider === 'elevenlabs' &&
    ((!storedKey && !trimmedApiKey) ||
      !trimmedVoiceId ||
      (elevenLabsPurpose === 'conversation' &&
        !storedKeys.apiKey &&
        trimmedOpenAIApiKey.length < MIN_OPENAI_KEY_LENGTH));
  const providerName = provider === 'openai' ? 'OpenAI' : 'ElevenLabs';

  const handleSave = async () => {
    if (
      (keyRequired && trimmedApiKey.length < minimumLength) ||
      elevenLabsSetupIncomplete ||
      saving
    ) {
      return;
    }
    if (provider === 'elevenlabs') {
      if (!onSaveElevenLabsSetup) return;
      const controller = new AbortController();
      const generation = ++saveGenerationRef.current;
      saveControllerRef.current = controller;
      setSaving(true);
      try {
        await onSaveElevenLabsSetup({
          purpose: elevenLabsPurpose,
          ...(elevenLabsPurpose === 'conversation' && trimmedOpenAIApiKey
            ? { openAIApiKey: trimmedOpenAIApiKey }
            : {}),
          apiKey: trimmedApiKey || storedKey || '',
          voiceId: trimmedVoiceId,
          signal: controller.signal,
        });
        if (
          controller.signal.aborted ||
          generation !== saveGenerationRef.current
        )
          return;
      } catch {
        return;
      } finally {
        if (saveControllerRef.current === controller) {
          saveControllerRef.current = null;
          setSaving(false);
        }
      }
    } else if (trimmedApiKey) {
      onSave(trimmedApiKey);
    }
    setApiKey('');
    setOpenAIApiKey('');
  };

  useEffect(() => {
    if (isOpen) setVoiceId(storedVoiceId ?? '');
  }, [isOpen, storedVoiceId, elevenLabsPurpose]);

  const handleClose = () => {
    saveGenerationRef.current += 1;
    saveControllerRef.current?.abort();
    saveControllerRef.current = null;
    setSaving(false);
    setApiKey('');
    setOpenAIApiKey('');
    setVoiceId(storedVoiceId ?? '');
    onClose();
  };

  const handleRemove = () => {
    saveGenerationRef.current += 1;
    saveControllerRef.current?.abort();
    saveControllerRef.current = null;
    setSaving(false);
    setApiKey('');
    setOpenAIApiKey('');
    setVoiceId('');
    onRemove?.();
  };

  // Both effects are gated on isOpen rather than mounted/unmounted below it —
  // the drawer stays mounted across open/close (see the save/reopen and
  // Cancel/reopen tests), so hooks must run unconditionally on every render.
  useEffect(
    () => () => {
      saveGenerationRef.current += 1;
      saveControllerRef.current?.abort();
    },
    [],
  );

  useEffect(() => {
    if (!isOpen) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    returnFocusRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    dialog.showModal();
    inputRef.current?.focus();
    return () => {
      if (dialog.open) dialog.close();
      const returnFocus = returnFocusRef.current;
      returnFocusRef.current = null;
      if (returnFocus?.isConnected) returnFocus.focus();
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        handleClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = Array.from(
        panelRef.current?.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      );
      if (focusable.length === 0) {
        event.preventDefault();
        return;
      }
      const first = focusable[0];
      const last = focusable.at(-1);
      if (!first || !last) return;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
    // Deps deliberately narrowed to [isOpen]: handleClose is recreated every
    // render but is stable in intent (always clears apiKey + calls onClose),
    // so tracking it would just thrash the listener on unrelated re-renders.
    // oxlint-disable-next-line react/exhaustive-deps -- The listener follows drawer visibility; its close operation has stable intent.
  }, [isOpen]);

  if (!isOpen) return null;

  return createPortal(
    <dialog
      ref={dialogRef}
      aria-modal="true"
      aria-labelledby={headingId}
      className="key-drawer fixed inset-0 m-0 flex h-full max-h-none w-full max-w-none items-center justify-center overflow-y-auto border-0 bg-black/50 p-4"
      onCancel={(event) => {
        event.preventDefault();
        handleClose();
      }}
    >
      <div
        ref={panelRef}
        className="surface my-auto max-h-[calc(100dvh-2rem)] w-full max-w-md overflow-y-auto p-6"
      >
        <p className="eyebrow">BYOK Playground</p>
        <h2 id={headingId} className="mt-1 text-lg font-semibold text-ink">
          Add your {providerName} key
        </h2>

        <label className="mt-4 block text-sm text-ink-2" htmlFor={inputId}>
          {provider === 'openai' ? 'API key' : `${providerName} API key`}
        </label>
        <input
          id={inputId}
          ref={inputRef}
          type="password"
          value={apiKey}
          disabled={saving}
          onChange={(e) => setApiKey(e.target.value)}
          placeholder={storedKey ? 'set for this session' : 'sk-...'}
          autoComplete="off"
          aria-describedby={isTooShort ? hintId : undefined}
          className="mt-1 w-full rounded-md border px-3 py-2 text-sm text-ink"
          style={{
            borderColor: 'var(--line-2)',
            background: 'rgba(255, 255, 255, 0.03)',
          }}
        />
        {isTooShort && (
          <p id={hintId} className="mt-1 text-xs text-pink">
            Enter the complete API key.
          </p>
        )}
        {provider === 'elevenlabs' && (
          <>
            {elevenLabsPurpose === 'conversation' && !storedKeys.apiKey && (
              <>
                <label
                  className="mt-4 block text-sm text-ink-2"
                  htmlFor={`${inputId}-openai`}
                >
                  OpenAI planning API key
                </label>
                <input
                  id={`${inputId}-openai`}
                  type="password"
                  value={openAIApiKey}
                  disabled={saving}
                  onChange={(event) => setOpenAIApiKey(event.target.value)}
                  autoComplete="off"
                  className="mt-1 w-full rounded-md border px-3 py-2 text-sm text-ink"
                />
                {isOpenAIKeyTooShort && (
                  <p className="mt-1 text-xs text-pink">
                    Enter the complete OpenAI API key.
                  </p>
                )}
              </>
            )}
            <label
              className="mt-4 block text-sm text-ink-2"
              htmlFor={`${inputId}-voice`}
            >
              ElevenLabs voice ID
            </label>
            <input
              id={`${inputId}-voice`}
              value={voiceId}
              disabled={saving}
              onChange={(event) => setVoiceId(event.target.value)}
              autoComplete="off"
              className="mt-1 w-full rounded-md border px-3 py-2 text-sm text-ink"
            />
          </>
        )}

        <p className="mt-3 text-sm text-ink-3">
          {provider === 'openai' ? (
            <>
              Your key stays in browser memory and disappears when you reload or
              close this page. Voice connects to OpenAI directly. Text requests
              go through our server, which holds the key in memory only — never
              written to disk or logs.
            </>
          ) : (
            <>
              {elevenLabsPurpose === 'speech'
                ? 'Standalone speech uses only your ElevenLabs key and voice ID, sent directly to ElevenLabs. It needs no OpenAI planning key and creates no agent or tools. Your key stays in browser memory and disappears on reload.'
                : 'The OpenAI key is only for Maelstrom Engine planning. The separate ElevenLabs key stays in browser memory and is sent directly to ElevenLabs. Saving provisions a dedicated authenticated agent and three client tools in your ElevenLabs account; these vendor-side resources are durable and may incur charges. Setup requires ElevenLabs agent/tool read and write permissions plus access to the selected voice. Save does not start a conversation or open the microphone.'}
            </>
          )}
        </p>

        {errorMessage && (
          <p
            role="alert"
            className="mt-2 rounded-md border border-pink/30 bg-pink/10 px-3 py-1.5 text-xs text-pink"
          >
            {errorMessage}
          </p>
        )}

        <div className="mt-5 flex items-center justify-between">
          <RunLocallyLink />
          <div className="flex gap-2">
            {(provider === 'elevenlabs' && elevenLabsPurpose === 'speech'
              ? storedKeys.speechElevenLabsApiKey ||
                storedKeys.speechElevenLabsVoiceId
              : storedKey) && (
              <button
                type="button"
                onClick={handleRemove}
                className="btn btn-ghost px-4 py-2 text-sm text-pink"
              >
                {provider === 'elevenlabs' && elevenLabsPurpose === 'speech'
                  ? 'Remove speech setup'
                  : 'Remove key'}
              </button>
            )}
            <button
              type="button"
              onClick={handleClose}
              className="btn btn-ghost px-4 py-2 text-sm"
            >
              {saving ? 'Cancel setup' : 'Cancel'}
            </button>
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={
                saving ||
                (keyRequired && trimmedApiKey.length < minimumLength) ||
                elevenLabsSetupIncomplete ||
                isOpenAIKeyTooShort
              }
              className="btn btn-primary px-4 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-50"
            >
              {saving ? 'Saving…' : 'Save'}
            </button>
          </div>
        </div>
      </div>
    </dialog>,
    document.body,
  );
}
