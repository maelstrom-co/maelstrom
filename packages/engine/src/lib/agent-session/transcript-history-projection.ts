import type {
  AgentUiHistoryOutcome,
  MessageId,
  RunId,
  SessionHistoryEntry,
  SessionId,
} from '@maelstrom-co/protocol';

import { assertNever } from '../assert-never.js';
import { capScreenNote } from './screen-note.js';
import type { TranscriptEntry } from './transcript.js';

/**
 * Projects transcript entries into session history, oldest first. Each run
 * that recorded a user input becomes one `turn` at the position of that
 * input: its reply text and budget closing message joined by a blank line as
 * `assistantMessage`, and its UI change notes joined by `; ` as `uiChange`.
 * Each injected message becomes one `injection`. Tool calls, tool results,
 * screen notes and model-loop endings never project, and a run with no recorded user
 * input projects nothing.
 */
export function projectTranscriptHistory(
  entries: readonly TranscriptEntry[],
  sessionId: SessionId,
): SessionHistoryEntry[] {
  const turns = new Map<RunId, TurnDraft>();
  const order: (TurnDraft | SessionHistoryEntry)[] = [];
  for (const entry of entries) {
    switch (entry.kind) {
      case 'user_input': {
        const turn: TurnDraft = {
          id: entry.inputId,
          timestamp: entry.timestamp,
          userIntent: entry.text,
          replies: [],
          uiChanges: [],
        };
        turns.set(entry.runId, turn);
        order.push(turn);
        break;
      }
      case 'reply_text': {
        const replies = turns.get(entry.runId)?.replies;
        const last = replies?.at(-1);
        if (last !== undefined && last.turnId === entry.turnId)
          last.text += entry.text;
        else replies?.push({ turnId: entry.turnId, text: entry.text });
        break;
      }
      case 'closing_message':
        turns.get(entry.runId)?.replies.push({ text: entry.text });
        break;
      case 'ui_change':
        turns.get(entry.runId)?.uiChanges.push(entry.text);
        break;
      case 'injected_message':
        order.push({
          kind: 'injection',
          id: entry.messageId,
          sessionId,
          timestamp: entry.timestamp,
          content: entry.content,
        });
        break;
      case 'tool_call':
      case 'tool_result':
      case 'screen_note':
        break;
      case 'ending': {
        const turn = turns.get(entry.runId);
        if (turn && entry.uiOutcome) turn.uiOutcome = entry.uiOutcome;
        break;
      }
      default:
        assertNever(entry, 'transcript entry');
    }
  }
  return order.map((item) =>
    'kind' in item ? item : historyTurnOf(item, sessionId),
  );
}

interface TurnDraft {
  readonly id: MessageId;
  readonly timestamp: number;
  readonly userIntent: string;
  readonly replies: { readonly turnId?: string; text: string }[];
  readonly uiChanges: string[];
  uiOutcome?: AgentUiHistoryOutcome;
}

function historyTurnOf(
  { id, timestamp, userIntent, replies, uiChanges, uiOutcome }: TurnDraft,
  sessionId: SessionId,
): SessionHistoryEntry {
  return {
    kind: 'turn',
    id,
    sessionId,
    timestamp,
    userIntent,
    ...(uiOutcome === undefined
      ? {}
      : { uiOutcome: structuredClone(uiOutcome) }),
    ...(replies.length === 0
      ? {}
      : { assistantMessage: replies.map(({ text }) => text).join('\n\n') }),
    ...(uiChanges.length === 0
      ? {}
      : { uiChange: capScreenNote(uiChanges.join('; ')) }),
  };
}
