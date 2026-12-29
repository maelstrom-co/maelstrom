import type {
  AgentUiHistoryOutcome,
  Brand,
  CallId,
  MessageId,
  RunId,
  SessionHistoryEntry,
  SessionId,
} from '@maelstrom-co/protocol';
import type { ModelMessage } from '@tanstack/ai';

import { assertNever } from '../assert-never.js';
import type { AgentRunBudgetLimit } from './agent-run.js';
import { projectTranscriptHistory } from './transcript-history-projection.js';

/**
 * Names one tool call across the whole session as `<runId>:<callId>`, so a
 * later run can point back at a call an earlier run made.
 */
export type ToolCallRef = Brand<string, 'ToolCallRef'>;

/** Builds the session-wide {@link ToolCallRef} of one call of one run. */
export function toolCallRef(runId: RunId, callId: CallId): ToolCallRef {
  return `${runId}:${callId}` as ToolCallRef;
}

/**
 * Renders a screen note as the line a {@link Transcript} renders it,
 * `[screen <turnId>] <text>`, for handing the same line to a run in progress.
 */
export function renderScreenNote(turnId: string, text: string): string {
  return `[screen ${turnId}] ${text}`;
}

/**
 * The in-memory record of what one connection's runs emitted, rendered into
 * the prior messages of each later run and projected into the session
 * history. It keeps tool summaries only, never full tool results, and
 * accepts no identity. It keeps only the most recent runs and injected
 * messages that fit its character bound, see {@link TranscriptOptions.maxChars}.
 */
export interface Transcript {
  /**
   * Records the utterance that started a run. The run's history turn takes
   * `inputId` as its id and `timestamp`, wall-clock milliseconds, as its time.
   */
  recordUserInput(
    runId: RunId,
    inputId: MessageId,
    text: string,
    timestamp: number,
  ): void;
  /**
   * Records streamed reply text of one model turn. Consecutive fragments of
   * the same turn join into one reply, so text cut short by an abnormal
   * ending stays as it was sent.
   */
  recordMessage(runId: RunId, turnId: string, text: string): void;
  /** Records a tool call the model requested, with the arguments it sent. */
  recordToolCall(
    runId: RunId,
    callId: CallId,
    name: string,
    args: unknown,
  ): void;
  /** Records how a tool call settled, by its user-safe summary. */
  recordToolResult(
    runId: RunId,
    callId: CallId,
    ok: boolean,
    summary: string,
  ): void;
  /**
   * Records a one-line note about a `change_screen` outcome that settled
   * after its run stopped waiting. It belongs to the run, so it leaves with that run on eviction. A note recorded after its
   * run was evicted is kept until the bound evicts it.
   */
  recordScreenNote(runId: RunId, turnId: string, text: string): void;
  /**
   * Calls `listener` with each screen note recorded from now on, right after
   * recording it. Returns a function that stops the calls.
   */
  onScreenNote(
    listener: (runId: RunId, turnId: string, text: string) => void,
  ): () => void;
  /**
   * Records a one-line note about a UI change that went out for a run, live
   * or late. It belongs to the run for eviction, appears in that run's
   * history turn and never renders into the prior messages.
   */
  recordUiChange(runId: RunId, turnId: string | undefined, text: string): void;
  /** Records the closing message a run sent when a budget ran out. */
  recordClosingMessage(runId: RunId, text: string): void;
  /**
   * Records how a run ended. A completed run adds nothing to the rendering.
   * Other endings render with their reason and user-safe fields, never with
   * a cancellation cause.
   */
  recordEnding(runId: RunId, ending: TranscriptRunEnding): void;
  /**
   * Records an assistant message a developer injected, rendered verbatim as
   * `assistant` content. Its id is remembered for the transcript's life,
   * even after eviction, so a repeat answers `deduped`. Content longer than
   * {@link TranscriptOptions.maxChars} answers `too_long`, and a new id past
   * {@link TranscriptOptions.maxRememberedInjectionIds} answers
   * `capacity_reached`. Neither is recorded.
   */
  recordInjectedMessage(message: InjectedMessage): InjectedMessageOutcome;
  /**
   * Renders every retained entry, oldest first. User inputs become
   * `user` messages, and so do screen notes. Reply text, tool calls, tool
   * summaries, closing messages, injected messages and abnormal endings
   * become `assistant` content, with consecutive entries of the same role
   * joined by newlines into one message. UI change notes render nothing.
   */
  renderPriorMessages(): ModelMessage<string>[];
  /**
   * Projects the retained entries into the session history of `sessionId`,
   * oldest first: one turn per run that recorded a user input and one entry
   * per injected message.
   */
  readHistory(sessionId: SessionId): SessionHistoryEntry[];
  /**
   * Calls `listener` right after a recording changes what a history entry
   * shows: a user input, reply text, a closing message, a UI change note or
   * an injected message. Also calls it with `run_ended` when a run's ending
   * is recorded, even though the ending changes nothing the entry shows.
   * Returns a function that stops the calls.
   */
  onHistoryChange(
    listener: (key: HistoryEntryKey, change: HistoryChange) => void,
  ): () => void;
  /**
   * Projects the one history entry `key` names, as {@link readHistory}
   * would show it. Undefined when the entry is not retained or its run
   * recorded no user input.
   */
  readHistoryEntry(
    sessionId: SessionId,
    key: HistoryEntryKey,
  ): SessionHistoryEntry | undefined;
}

/** Names one history entry: the turn of a run, or an injected message. */
export type HistoryEntryKey =
  | { readonly kind: 'run'; readonly runId: RunId }
  | { readonly kind: 'injection'; readonly messageId: MessageId };

/** What a recording that called a history listener recorded. */
export type HistoryChange =
  | 'user_input'
  | 'reply_text'
  | 'closing_message'
  | 'ui_change'
  | 'injected_message'
  | 'run_ended'
  | 'ui_settled';

/** How a run ended, as a {@link Transcript} records it. */
export type TranscriptRunEnding = (
  | { readonly reason: 'completed' }
  | { readonly reason: 'cancelled' }
  | {
      readonly reason: 'error';
      /** Machine-readable failure kind. */
      readonly code: string;
      /** User-safe failure description. */
      readonly error: string;
    }
  | {
      readonly reason: 'budget';
      /** The cap that ran out. */
      readonly limit: AgentRunBudgetLimit;
      /** Set when the token cap could not be checked. */
      readonly usageUnknown?: true;
    }
) & {
  /** UI-only evidence for application history. It does not enter model context. */
  readonly uiOutcome?: AgentUiHistoryOutcome;
};

/** An assistant message a developer injected into the conversation. */
export interface InjectedMessage {
  /** The message id, used for history and to dedupe repeats. */
  readonly id: MessageId;
  /** The assistant text, recorded verbatim. */
  readonly content: string;
  /** Wall-clock milliseconds stamped on the history entry. */
  readonly timestamp: number;
}

/** What {@link Transcript.recordInjectedMessage} did with a message. */
export type InjectedMessageOutcome =
  | 'inserted'
  | 'deduped'
  | 'too_long'
  | 'capacity_reached';

/**
 * Default most characters a {@link Transcript} keeps across its recorded
 * groups, runs and injected messages, UI change notes included, before
 * evicting the oldest. Also the default most characters one injected message
 * may have.
 */
export const TRANSCRIPT_MAX_CHARS = 64_000;

/** Default most injected message ids a {@link Transcript} remembers. */
export const TRANSCRIPT_MAX_REMEMBERED_INJECTION_IDS = 4_096;

/** Options of {@link createTranscript}. */
export interface TranscriptOptions {
  /**
   * Most characters to keep across all recorded groups, counting rendered
   * characters and UI change notes. A group is one run, or one injected
   * message. When the total exceeds it, whole groups leave oldest first, so
   * a run's input, replies, tool calls, tool results, notes and ending
   * always leave together. The newest run, the one most recently started,
   * and an injected message recorded after it started, the newest one only,
   * are always kept, even when they alone exceed the bound. Also the most characters one injected message may
   * take. Defaults to {@link TRANSCRIPT_MAX_CHARS}.
   */
  readonly maxChars?: number;
  /**
   * Most injected message ids remembered for dedupe. Defaults to
   * {@link TRANSCRIPT_MAX_REMEMBERED_INJECTION_IDS}.
   */
  readonly maxRememberedInjectionIds?: number;
}

/** Creates an empty {@link Transcript}. */
export function createTranscript({
  maxChars = TRANSCRIPT_MAX_CHARS,
  maxRememberedInjectionIds = TRANSCRIPT_MAX_REMEMBERED_INJECTION_IDS,
}: TranscriptOptions = {}): Transcript {
  const entries: TranscriptEntry[] = [];
  const runsWithReplyText = new Set<RunId>();
  const injectedIds = new Set<MessageId>();
  const screenNoteListeners = new Set<
    (runId: RunId, turnId: string, text: string) => void
  >();
  const historyListeners = new Set<
    (key: HistoryEntryKey, change: HistoryChange) => void
  >();
  const historyChanged = (key: HistoryEntryKey, change: HistoryChange) => {
    for (const listener of historyListeners) listener(key, change);
  };
  let totalChars = 0;
  let newestRunId: RunId | undefined;
  let newestInjectionId: MessageId | undefined;

  const append = (entry: TranscriptEntry) => {
    entries.push(entry);
    totalChars += entryChars(entry);
    evictOldestGroups();
  };

  const isProtected = (entry: TranscriptEntry) =>
    entry.kind === 'injected_message'
      ? entry.messageId === newestInjectionId
      : entry.runId === newestRunId;

  const evictOldestGroups = () => {
    while (totalChars > maxChars) {
      const oldest = entries.find((entry) => !isProtected(entry));
      if (oldest === undefined) return;
      const group = groupOf(oldest);
      for (let index = entries.length - 1; index >= 0; index -= 1) {
        const entry = entries[index];
        if (entry === undefined || groupOf(entry) !== group) continue;
        totalChars -= entryChars(entry);
        entries.splice(index, 1);
      }
      if (oldest.kind !== 'injected_message')
        runsWithReplyText.delete(oldest.runId);
    }
  };

  return {
    recordUserInput(runId, inputId, text, timestamp) {
      newestRunId = runId;
      newestInjectionId = undefined;
      append({ kind: 'user_input', runId, inputId, text, timestamp });
      historyChanged({ kind: 'run', runId }, 'user_input');
    },
    recordMessage(runId, turnId, text) {
      if (text.length === 0) return;
      runsWithReplyText.add(runId);
      const open = openReplyOf(entries, turnId);
      if (open !== undefined) {
        open.text += text;
        totalChars += text.length;
        evictOldestGroups();
      } else {
        append({ kind: 'reply_text', runId, turnId, text });
      }
      historyChanged({ kind: 'run', runId }, 'reply_text');
    },
    recordToolCall(runId, callId, name, args) {
      append({
        kind: 'tool_call',
        runId,
        ref: toolCallRef(runId, callId),
        name,
        args: serializeToolArguments(args),
      });
    },
    recordToolResult(runId, callId, ok, summary) {
      append({
        kind: 'tool_result',
        runId,
        ref: toolCallRef(runId, callId),
        ok,
        summary,
      });
    },
    recordScreenNote(runId, turnId, text) {
      append({ kind: 'screen_note', runId, turnId, text });
      for (const listener of screenNoteListeners) listener(runId, turnId, text);
    },
    onScreenNote(listener) {
      screenNoteListeners.add(listener);
      return () => {
        screenNoteListeners.delete(listener);
      };
    },
    recordUiChange(runId, turnId, text) {
      // A late change for an evicted run would only spend the bound.
      if (
        !entries.some(
          (entry) => entry.kind !== 'injected_message' && entry.runId === runId,
        )
      )
        return;
      append({
        kind: 'ui_change',
        runId,
        ...(turnId === undefined ? {} : { turnId }),
        text,
      });
      historyChanged({ kind: 'run', runId }, 'ui_change');
    },
    recordClosingMessage(runId, text) {
      append({ kind: 'closing_message', runId, text });
      historyChanged({ kind: 'run', runId }, 'closing_message');
    },
    recordEnding(runId, ending) {
      const line = describeEnding(runId, ending, runsWithReplyText.has(runId));
      if (line !== undefined || ending.uiOutcome !== undefined)
        append({
          kind: 'ending',
          runId,
          line,
          uiOutcome: ending.uiOutcome && structuredClone(ending.uiOutcome),
        });
      historyChanged(
        { kind: 'run', runId },
        ending.uiOutcome === undefined ? 'run_ended' : 'ui_settled',
      );
    },
    recordInjectedMessage({ id, content, timestamp }) {
      if (injectedIds.has(id)) return 'deduped';
      if (content.length > maxChars) return 'too_long';
      if (injectedIds.size >= maxRememberedInjectionIds)
        return 'capacity_reached';
      injectedIds.add(id);
      newestInjectionId = id;
      append({ kind: 'injected_message', messageId: id, content, timestamp });
      historyChanged({ kind: 'injection', messageId: id }, 'injected_message');
      return 'inserted';
    },
    readHistory(sessionId) {
      return projectTranscriptHistory(entries, sessionId);
    },
    onHistoryChange(listener) {
      historyListeners.add(listener);
      return () => {
        historyListeners.delete(listener);
      };
    },
    readHistoryEntry(sessionId, key) {
      const owned = entries.filter((entry) =>
        key.kind === 'run'
          ? entry.kind !== 'injected_message' && entry.runId === key.runId
          : entry.kind === 'injected_message' &&
            entry.messageId === key.messageId,
      );
      return projectTranscriptHistory(owned, sessionId)[0];
    },
    renderPriorMessages() {
      const messages: ModelMessage<string>[] = [];
      for (const entry of entries) {
        if (entry.kind === 'ui_change') continue;
        if (entry.kind === 'user_input' && entry.text === '') continue;
        const role =
          entry.kind === 'user_input' || entry.kind === 'screen_note'
            ? 'user'
            : 'assistant';
        const content = renderEntry(entry);
        if (entry.kind === 'ending' && entry.line === undefined) continue;
        const last = messages.at(-1);
        if (last?.role === role) {
          last.content = `${last.content}\n${content}`;
        } else {
          messages.push({ role, content });
        }
      }
      return messages;
    },
  };
}

/**
 * One retained record of a {@link Transcript}, in recording order. Every
 * kind but `injected_message` belongs to a run.
 */
export type TranscriptEntry =
  | {
      readonly kind: 'user_input';
      readonly runId: RunId;
      readonly inputId: MessageId;
      readonly text: string;
      readonly timestamp: number;
    }
  | {
      readonly kind: 'reply_text';
      readonly runId: RunId;
      readonly turnId: string;
      text: string;
    }
  | {
      readonly kind: 'tool_call';
      readonly runId: RunId;
      readonly ref: ToolCallRef;
      readonly name: string;
      readonly args: string;
    }
  | {
      readonly kind: 'tool_result';
      readonly runId: RunId;
      readonly ref: ToolCallRef;
      readonly ok: boolean;
      readonly summary: string;
    }
  | {
      readonly kind: 'screen_note';
      readonly runId: RunId;
      readonly turnId: string;
      readonly text: string;
    }
  | {
      readonly kind: 'closing_message';
      readonly runId: RunId;
      readonly text: string;
    }
  | {
      readonly kind: 'ui_change';
      readonly runId: RunId;
      readonly turnId?: string;
      readonly text: string;
    }
  | {
      readonly kind: 'injected_message';
      readonly messageId: MessageId;
      readonly content: string;
      readonly timestamp: number;
    }
  | {
      readonly kind: 'ending';
      readonly runId: RunId;
      readonly line: string | undefined;
      readonly uiOutcome?: AgentUiHistoryOutcome;
    };

function openReplyOf(
  entries: readonly TranscriptEntry[],
  turnId: string,
): Extract<TranscriptEntry, { kind: 'reply_text' }> | undefined {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry?.kind === 'reply_text')
      return entry.turnId === turnId ? entry : undefined;
    if (entry?.kind !== 'ui_change' && entry?.kind !== 'injected_message')
      return undefined;
  }
  return undefined;
}

function groupOf(entry: TranscriptEntry): string {
  return entry.kind === 'injected_message'
    ? `injection:${entry.messageId}`
    : `run:${entry.runId}`;
}

function entryChars(entry: TranscriptEntry): number {
  return (
    renderEntry(entry).length +
    (entry.kind === 'ending' && entry.uiOutcome !== undefined
      ? JSON.stringify(entry.uiOutcome).length
      : 0)
  );
}

function renderEntry(entry: TranscriptEntry): string {
  switch (entry.kind) {
    case 'user_input':
    case 'reply_text':
    case 'ui_change':
      return entry.text;
    case 'injected_message':
      return entry.content;
    case 'tool_call':
      return `[tool call ${entry.ref}] ${entry.name} ${entry.args}`;
    case 'tool_result':
      return `[tool result ${entry.ref}] ${entry.ok ? 'ok' : 'failed'}: ${entry.summary}`;
    case 'screen_note':
      return renderScreenNote(entry.turnId, entry.text);
    case 'closing_message':
      return `[closing message ${entry.runId}] ${entry.text}`;
    case 'ending':
      return entry.line ?? '';
    default:
      return assertNever(entry, 'transcript entry');
  }
}

function describeEnding(
  runId: RunId,
  finished: TranscriptRunEnding,
  hasReplyText: boolean,
): string | undefined {
  const partialNote = hasReplyText ? ', reply above is partial' : '';
  switch (finished.reason) {
    case 'completed':
      return undefined;
    case 'budget': {
      const usageNote = finished.usageUnknown ? ', usage unknown' : '';
      return `[run ${runId} ended: budget, limit ${finished.limit}${usageNote}]`;
    }
    case 'error':
      return `[run ${runId} ended: error ${finished.code}, ${finished.error}${partialNote}]`;
    case 'cancelled':
      return `[run ${runId} ended: cancelled${partialNote}]`;
    default:
      return assertNever(finished, 'agent run ending');
  }
}

function serializeToolArguments(args: unknown): string {
  try {
    return JSON.stringify(args) ?? 'null';
  } catch {
    return '"[unserializable arguments]"';
  }
}
