import type { TimedTranscriptFragment } from '@maelstrom-co/client';

/** Default upper bound on one fragment's text, in characters. */
export const DEFAULT_MAX_FRAGMENT_CHARS = 16384;

/**
 * Shared acceptance rule for adapter transcript fragments, so every session
 * event subscriber accepts exactly the same evidence.
 */
/** Validates fragment identity and timeline metadata without constraining text length. */
export function isValidFragmentMetadata(
  fragment: TimedTranscriptFragment,
): boolean {
  return (
    typeof fragment.id === 'string' &&
    fragment.id.length > 0 &&
    fragment.id.length <= 256 &&
    (fragment.role === 'user' || fragment.role === 'assistant') &&
    typeof fragment.speakerId === 'string' &&
    fragment.speakerId.length > 0 &&
    fragment.speakerId.length <= 256 &&
    typeof fragment.text === 'string' &&
    Number.isFinite(fragment.startMs) &&
    Number.isFinite(fragment.endMs) &&
    fragment.startMs >= 0 &&
    fragment.endMs >= fragment.startMs
  );
}

/** Validates fragment identity, metadata, and the configured text bound. */
export function isValidFragment(
  fragment: TimedTranscriptFragment,
  maxFragmentChars: number = DEFAULT_MAX_FRAGMENT_CHARS,
): boolean {
  return (
    isValidFragmentMetadata(fragment) &&
    fragment.text.length <= maxFragmentChars
  );
}
