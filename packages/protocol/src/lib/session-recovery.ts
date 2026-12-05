import { z } from 'zod';

import { type MessageId, MessageIdSchema } from './message.ts';
import {
  type SessionHistoryEntry,
  SessionHistoryEntryArraySchema,
} from './session-history-entry.ts';

/** A Runtime-recorded permanent interruption, not a browser transport inference. */
export interface SessionUnknownAttempt {
  /** Original Agent input identity; never an execution handle. */
  readonly inputId: MessageId;
  /** No completion may be inferred or replayed from this record. */
  readonly outcome: 'unknown';
}

/** One authorized read of retained completions and separately recorded interruptions. */
export interface SessionRecoverySnapshot {
  /** Ordered completed history, compatible with getHistory(). */
  readonly entries: readonly SessionHistoryEntry[];
  /** Ordered permanent unknown outcomes, without content or internal custody identifiers. */
  readonly unknownAttempts: readonly SessionUnknownAttempt[];
}

/** Strict public interruption record validator. Pending work is not permanent unknown. */
export const SessionUnknownAttemptSchema = z
  .object({
    inputId: MessageIdSchema,
    outcome: z.literal('unknown'),
  })
  .strict();

/** Validates an additive snapshot without replacing completed-history semantics. */
export const SessionRecoverySnapshotSchema = z
  .object({
    entries: SessionHistoryEntryArraySchema,
    unknownAttempts: z.array(SessionUnknownAttemptSchema),
  })
  .strict()
  .superRefine((snapshot, context) => {
    const ids = new Set(snapshot.entries.map((entry) => entry.id));
    for (const attempt of snapshot.unknownAttempts) {
      if (ids.has(attempt.inputId)) {
        context.addIssue({
          code: 'custom',
          message: 'Conflicting recovery evidence.',
        });
        return;
      }
      ids.add(attempt.inputId);
    }
  });
