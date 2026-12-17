import { z } from 'zod';

import type { Mutable } from './_drift-guards.ts';
import {
  type AgentUiHistoryOutcome,
  AgentUiHistoryOutcomeSchema,
} from './agent-ui-settlement.ts';
import type { MessageId } from './message.ts';
import { MessageIdSchema } from './message.ts';
import type { SessionId } from './session.ts';
import { SessionIdSchema } from './session.ts';

/**
 * Wire-format projection of a single history entry, returned by
 * `Engine.getHistory` and by an Agent Session connection's `getHistory`, and
 * surfaced to clients through the connector and orchestrator layers.
 *
 * Intentionally smaller than what the engine records: an Agent Session keeps
 * tool calls, tool results and run endings in its transcript, and the legacy
 * history store keeps full chart requests and responses. Clients resuming a
 * conversation only need enough to render the chat (the user's intent, the
 * assistant's reply and a line about any UI change), so the wire DTO carries
 * those directly and lets the engine evolve its internal record without
 * breaking the contract.
 *
 * `kind` discriminates a conversation turn (`turn`) from a developer-supplied
 * assistant message (`injection`).
 *
 *  - `turn`: `userIntent` is the user-facing text of the turn. May be `''`
 *    when the turn carried no user intent (e.g. a layout-only update from a
 *    resize). Empty is a legal value with semantic meaning ("no user input on
 *    this turn"). `assistantMessage` is the assistant's reply, absent when
 *    the turn shipped without one. `uiChange` is a line about the UI changes
 *    the turn sent and their outcomes, absent until one settles.
 *  - `injection`: `content` is the injected assistant text verbatim.
 *
 * The exact derivation of `userIntent` is the engine's choice. Clients SHOULD
 * treat the field as opaque text suitable for direct rendering.
 *
 * `id` is the MessageId of the input that started the turn, or of the
 * injected message, so callers can dedupe against locally-known requests.
 * A turn and an injection can carry the same `id`, so `kind` and `id`
 * together identify an entry.
 * `timestamp` is wall-clock milliseconds (guaranteed finite by the wire
 * schema).
 */
export type SessionHistoryEntry =
  | {
      readonly kind: 'turn';
      readonly id: MessageId;
      readonly sessionId: SessionId;
      readonly timestamp: number;
      readonly userIntent: string;
      readonly assistantMessage?: string;
      /**
       * One line about the UI changes this turn sent to the browser, written
       * by the Engine as `<outcome>: "<goal>"`, such as
       * `applied: "show order o-1"`. The goal is quoted as given: the user's
       * utterance on the UI-only route, or the goal the agent passed to
       * `change_screen`, which can carry exact values such as an order id.
       * Set for every change that went out whatever its outcome, so it also
       * reports a change that `failed` or whose outcome is `unknown`. Several
       * changes are joined by `; `. Absent when no change went out for the
       * turn, while a change still awaits its outcome, and on turns from the
       * request/reply history.
       */
      readonly uiChange?: string;
      /** Terminal evidence of a native UI-only run, including failed sibling goals. */
      readonly uiOutcome?: AgentUiHistoryOutcome;
    }
  | {
      readonly kind: 'injection';
      readonly id: MessageId;
      readonly sessionId: SessionId;
      readonly timestamp: number;
      readonly content: string;
    };

// ---------------------------------------------------------------------------
// Wire-format Zod parsers
//
// Engine.getHistory returns these to clients via the connector layer; the
// connectors must safeParse the array on ingress so a malformed server
// response surfaces at the boundary rather than as a TypeError deep in the
// consumer's render tree. Mirrors the EngineMessage schema treatment.
// ---------------------------------------------------------------------------

const baseShape = {
  id: MessageIdSchema,
  sessionId: SessionIdSchema,
  timestamp: z
    .number()
    .refine(Number.isFinite, { message: 'timestamp must be a finite number' }),
};

const TurnEntrySchema = z.object({
  ...baseShape,
  kind: z.literal('turn'),
  userIntent: z.string(),
  assistantMessage: z.string().optional(),
  uiChange: z.string().optional(),
  uiOutcome: AgentUiHistoryOutcomeSchema.optional(),
});

const InjectionEntrySchema = z.object({
  ...baseShape,
  kind: z.literal('injection'),
  content: z.string(),
});

/**
 * Wire-format Zod parser for {@link SessionHistoryEntry}. Dispatches on
 * `kind` and validates the per-variant payload.
 *
 * Empty `userIntent` / `assistantMessage` / `content` are *allowed* — they
 * are legal values with semantic meaning (an injection of `''` is rejected
 * upstream by `AssistantInjectionMessageSchema`, but a `turn` recorded with
 * no user-intent reasons legitimately has `userIntent: ''`). An absent
 * `assistantMessage` means the turn shipped without a reply, and an absent
 * `uiChange` means no UI change from the turn has settled.
 */
export const SessionHistoryEntrySchema = z.discriminatedUnion('kind', [
  TurnEntrySchema,
  InjectionEntrySchema,
]);

/**
 * Wire-format Zod parser for an array of {@link SessionHistoryEntry}. The
 * shape returned by `Engine.getHistory` and the connector layer's `getHistory`
 * methods. Co-located with the singular schema so wire-shape definitions stay
 * in one place — connectors `safeParse` against this directly instead of
 * each declaring its own `z.array(SessionHistoryEntrySchema)`.
 */
export const SessionHistoryEntryArraySchema = z.array(
  SessionHistoryEntrySchema,
);

// ---------------------------------------------------------------------------
// Drift guards. `Mutable<T>` (from `./_drift-guards.js`) strips `readonly`
// because `z.infer` does not synthesize it, and short-circuits on primitives
// so branded ids don't expand into a string-prototype mapped type.
// ---------------------------------------------------------------------------

type _InferredSessionHistoryEntry = z.infer<typeof SessionHistoryEntrySchema>;
const _sheFwd: Mutable<_InferredSessionHistoryEntry> extends Mutable<SessionHistoryEntry>
  ? true
  : false = true;
const _sheBwd: Mutable<SessionHistoryEntry> extends Mutable<_InferredSessionHistoryEntry>
  ? true
  : false = true;

void [_sheFwd, _sheBwd];
