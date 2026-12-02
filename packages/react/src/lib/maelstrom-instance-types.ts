import type {
  AgentConversationEvents,
  AgentHistorySnapshot,
  IntentSubmission,
  RequestOutcome,
} from '@maelstrom-co/client';
import type { VesselDefinition } from '@maelstrom-co/protocol';
import type { ComponentType } from 'react';

import type { ChartProps } from './chart/chart.js';
import type {
  DynamicVesselHandle,
  UntypedVesselProps,
} from './dynamic-vessel-types.js';
import type { ExtensionOutput, MaelstromExtension } from './extension-types.js';
import type { MaelstromState } from './maelstrom-state-types.js';
import type { MaelstromProviderProps } from './provider.js';
import type { UseAgentRunResult } from './use-agent-run.js';
import type {
  ActionRunnerLookup,
  AnyVesselEntry,
  ExtractVesselByIdFromEntries,
  TypedVesselProps,
  UpdateVesselPayload,
  UpdateVesselResult,
  VesselIds,
} from './vessel-entry-types.js';

/**
 * Reserved keys on the core instance shape. Extensions are forbidden from
 * defining keys with these names so `.with()` cannot silently overwrite
 * `Provider`, `Chart`, the hook surface, etc.
 */
export type ReservedInstanceKeys =
  | 'vessels'
  | 'Provider'
  | 'Chart'
  | 'useMaelstrom'
  | 'useVessel'
  | 'useActions'
  | 'useInstance'
  | 'useAgentRun'
  | 'useAgentHistory'
  | 'useAgentEvent'
  | 'useRequestOutcome'
  | 'useLatestRequestOutcome'
  | 'registerVessel'
  | 'updateVessel'
  | 'with';

/**
 * Branded compile-time guard: when an extension's return type contains any
 * `ReservedInstanceKeys`, the `with()` argument type narrows to this error
 * literal so the call no longer accepts the offending extension function.
 */
type ExtensionRejectsReserved<NewExt extends ExtensionOutput> =
  Extract<keyof NewExt, ReservedInstanceKeys> extends never
    ? MaelstromExtension<NewExt>
    : `Error: extension cannot define reserved Maelstrom key '${Extract<keyof NewExt & ReservedInstanceKeys, string>}'`;

/**
 * Core Maelstrom instance fields. Generic over `Ext` so the recursive
 * `with()` return type can carry accumulated extensions; the public type
 * is `MaelstromInstance<T, Ext> = MaelstromInstanceCore<T, Ext> & Ext`,
 * so extension fields are structurally part of the instance — no
 * intersection casts needed at the merge site.
 */
export interface MaelstromInstanceCore<
  T extends readonly AnyVesselEntry[],
  Ext extends ExtensionOutput = object,
> {
  vessels: T;
  Provider: ComponentType<MaelstromProviderProps>;
  Chart: ComponentType<ChartProps>;
  /**
   * Returns reactive Maelstrom state. Call with no args for the full state,
   * or pass a selector to subscribe to a slice and avoid re-renders when
   * unrelated fields change. Derived objects are shallow-compared.
   *
   * @example
   * const { processIntent, isProcessing } = m.useMaelstrom();
   *
   * @example
   * const isProcessing = m.useMaelstrom((s) => s.isProcessing);
   */
  useMaelstrom: {
    <TSelected>(selector: (state: MaelstromState) => TSelected): TSelected;
    (): MaelstromState;
  };

  /**
   * Returns typed vessel props for the given vessel ID and instance ID.
   * Returns null when the instance doesn't exist or belongs to a different vessel type.
   *
   * variantProps is a discriminated union narrowable via `variantProps.variant`.
   * executeAction moves the store Variant to the action's `transitionsTo` (if set) before the
   * handler runs, then dispatches to registered action runners via CommandProcessor. If the
   * handler fails, the Variant reverts unless a newer change already replaced it.
   *
   * @example
   * const props = m.useVessel('calendar', instanceId);
   * if (!props) return null;
   * // props.variantProps.variant === 'month' | 'week'
   */
  useVessel: <Id extends VesselIds<T>>(
    vesselId: Id,
    instanceId: string,
  ) => TypedVesselProps<ExtractVesselByIdFromEntries<T, Id>> | null;

  /**
   * Registers side-effect handlers for actions dispatched to an instance (both engine-initiated and user-initiated via executeAction).
   * Automatically unregisters on component unmount.
   *
   * Pass a stable runner reference (defined outside the component or wrapped in useMemo)
   * to prevent unnecessary re-registrations on each render.
   *
   * The runner needs a handler for every action not declared `effect: 'none'`, and the type
   * requires one. An action without a handler that is not declared `effect: 'none'` is skipped
   * and its Variant does not change, so a missing handler never reports success. An action
   * declared `effect: 'none'` needs no handler: its `transitionsTo` applies on its own.
   *
   * For Engine-planned actions the handler runs while the instance is still in its
   * pre-action Variant, and the action's `transitionsTo` applies after the handler succeeds.
   * Engine actions run only once this hook has registered a runner for the instance. A Vessel
   * whose actions are all declared `effect: 'none'` must still call `useActions`, with an empty
   * handler map. Otherwise its Engine actions are skipped after the readiness timeout and its
   * Variant does not change.
   *
   * Call this hook once per instance, in a component that stays mounted while the instance
   * moves between Variants, and render Variant-specific content as child components. React
   * registers the runner in an effect after commit, so a runner registered by a component that
   * mounts with the new Variant is not in place when the next action of the same Engine plan
   * runs. That action reaches the previous Variant's runner and is skipped when it finds no
   * handler there. Because one runner serves every Variant, read the current Variant inside a
   * handler when its behavior depends on it.
   *
   * @example
   * m.useActions('calendar', instanceId, {
   *   addEvent: async ({ title }) => {
   *     await saveEvent(title);
   *     return ok(undefined);
   *   },
   * });
   */
  useActions: <Id extends VesselIds<T>>(
    vesselId: Id,
    instanceId: string,
    runner: ActionRunnerLookup<T>[Id],
  ) => void;

  /**
   * Untyped escape hatch — returns props for any instance regardless of vessel type.
   * Works for both statically and dynamically registered vessels.
   * variantProps is `Record<string, unknown>` and action names are `string`.
   *
   * @example
   * const props = m.useInstance(instanceId);
   * if (!props) return null;
   * // props.vesselId tells you which vessel this is
   */
  useInstance: (instanceId: string) => UntypedVesselProps | null;

  /**
   * Returns the Agent Run state of the Provider's Orchestrator and a stable
   * `sendMessage` that sends text to the agent. `run` is the run of the most
   * recently sent input, `runs` keeps the recent history oldest first, and
   * `error` is the latest failure tied to no input or run. The component
   * re-renders when that state changes. Branch on `run.status` to render a
   * placeholder, a streaming reply, a lost conversation or a failure. A
   * message that never left the client shows as `not_submitted`.
   *
   * @example
   * ```tsx
   * const { run, sendMessage } = m.useAgentRun();
   * const onSubmit = (text: string) => {
   *   sendMessage(text);
   * };
   * if (run?.status === 'not_submitted') return <p role="alert">{run.error.message}</p>;
   * if (run?.status === 'streaming') return <p>{run.reply}</p>;
   * ```
   *
   * @experimental The agent loop is experimental in 0.3 and may change in any minor release.
   */
  useAgentRun: () => UseAgentRunResult;

  /**
   * Returns the conversation of the Provider's Orchestrator session, read from
   * `orchestrator.agent.history`, or the slice `selector` picks from it.
   * Mounting the first reader starts the history read, and the entries then
   * follow each turn the Engine pushes, oldest first. A turn whose Agent Run
   * is still going grows as the run streams. Branch on `status` for the read
   * itself: `loading` while it runs, `error` with `error` set when it failed.
   * The component re-renders only when the returned value changes, and a
   * derived object is compared shallowly.
   *
   * @example
   * ```tsx
   * const { status, entries } = m.useAgentHistory();
   * if (status === 'error') return <p role="alert">History unavailable.</p>;
   * return <ol>{entries.map((entry) => <li key={entry.id}>{entry.kind}</li>)}</ol>;
   * ```
   *
   * @example
   * ```ts
   * const entries = m.useAgentHistory((history) => history.entries);
   * ```
   *
   * @experimental The agent loop is experimental in 0.3 and may change in any minor release.
   */
  useAgentHistory: {
    <TSelected>(
      selector: (history: AgentHistorySnapshot) => TSelected,
    ): TSelected;
    (): AgentHistorySnapshot;
  };

  /**
   * Calls `handler` with every raw agent event of type `type` from the
   * Provider's Orchestrator while the component is mounted. The newest handler
   * is called without resubscribing, so it may be an inline function. The
   * payload type follows `type`.
   *
   * @example
   * ```ts
   * m.useAgentEvent('ui_change', ({ runId, changeId }) => {
   *   console.log('applied', runId, changeId);
   * });
   * ```
   *
   * @experimental The agent loop is experimental in 0.3 and may change in any minor release.
   */
  useAgentEvent: <K extends keyof AgentConversationEvents>(
    type: K,
    handler: (event: AgentConversationEvents[K]) => void,
  ) => void;

  /**
   * Returns the outcome of one submitted intent from the Provider's
   * Orchestrator, or `undefined` before a ticket is given or once the outcome
   * is no longer retained. Accepts the ticket from `enqueueIntent` or its id.
   * Voice and typed requests are recorded the same way. The outcome lists
   * the request's planned Actions in plan order with each Action's status and
   * the value its handler returned, carried through untouched. Only that request's own response batch
   * contributes, so Actions clicked directly never appear. An `unknown` status
   * may have had side effects: do not resubmit it automatically.
   *
   * @example
   * ```tsx
   * const { enqueueIntent } = m.useMaelstrom();
   * const [ticket, setTicket] = useState<IntentSubmission | null>(null);
   * const outcome = m.useRequestOutcome(ticket);
   * const updated = outcome?.actions.flatMap((a) =>
   *   a.status === 'ran' && typeof a.value === 'number' ? [a.value] : [],
   * );
   * ```
   */
  useRequestOutcome: (
    ticket: IntentSubmission | string | null | undefined,
  ) => RequestOutcome | undefined;

  /**
   * Returns the outcome of the most recently admitted request from the
   * Provider's Orchestrator, whether it was spoken or typed, or `undefined`
   * before any request is accepted. Immediate refusals are recorded but do not
   * become the latest request. Outcomes follow the same rules as
   * `useRequestOutcome`.
   *
   * @example
   * ```tsx
   * const outcome = m.useLatestRequestOutcome();
   * if (outcome?.status === 'applied') {
   *   const failed = outcome.actions.filter((a) => a.status === 'failed');
   * }
   * ```
   */
  useLatestRequestOutcome: () => RequestOutcome | undefined;

  /**
   * Dynamically register a vessel at runtime. Returns a typed handle with
   * scoped `useVessel`, `useActions`, `update()`, and `unregister()`.
   * Throws if the vessel fails validation.
   *
   * Must be called while a Provider is mounted. The vessel becomes available
   * for subsequent engine decisions (processIntent calls).
   *
   * @example
   * const handle = m.registerVessel(widgetEntry);
   * // In component:
   * const props = handle.useVessel(instanceId);
   * // Cleanup:
   * handle.unregister();
   */
  registerVessel: <V extends VesselDefinition>(
    entry: AnyVesselEntry<V>,
  ) => DynamicVesselHandle<V>;

  /**
   * Republish a registered vessel's definition — its description, variants,
   * and action parameters — without touching its component registration.
   *
   * Use this to keep the LLM-facing contract in sync with live data, e.g.
   * re-declaring an action parameter's `enum` as the underlying list changes.
   * Unlike `registerVessel`, this never re-wraps the component, so the vessel
   * does not remount and keeps any DOM/canvas state it owns.
   *
   * `updateVessel` replaces the definition wholesale — it does not merge —
   * so a rebuild that keeps only the variant or action being edited silently
   * drops every other one, and reports a conflict if any live instance's
   * current variant is missing from the rebuild. Map over every variant and
   * every action instead, as below, so nothing but the targeted parameter
   * changes.
   *
   * For a vessel id declared in `createMaelstrom({ vessels })`, every
   * variant's `props` must match the shape of some variant on that
   * vessel's factory-declared entry — the entry passed to
   * `createMaelstrom({ vessels })`, fixed at compile time — which is what
   * stops a rebuild from silently handing a mounted component a
   * `variantProps` object missing a field it destructures. That check is
   * per-vessel, not per-variant-key: it does not catch swapping two
   * variants' `props` shapes with each other. `actions`, `enum` values,
   * `description`, and `minSize` are not checked and stay free to change;
   * that is exactly the workflow the example below relies on.
   *
   * For a vessel id registered only at runtime via `registerVessel()`, `Id`
   * is outside `VesselIds<T>` and this function cannot name it — call
   * `update()` on the handle `registerVessel()` returns instead. That
   * handle is typed to its own inferred vessel definition, so it gets the
   * same `props`-shape check as above, just checked against the handle's
   * `V` rather than a factory-declared entry.
   *
   * The republish is lazy: it updates the local store immediately, but
   * nothing schedules a fresh engine request on its own. The engine keeps
   * working from the previous definition until some other event sends a
   * request — an intent, an action, a resize. If the change raises a
   * variant's `minSize`, live tiles on that variant also keep their old
   * rect until then.
   *
   * @returns `{ ok: true }` once the definition is committed. `{ ok: false,
   * conflict }` when the republish was refused for a recoverable,
   * user-triggerable reason — not a bug — and the previous definition
   * stays in force: `conflict.code === 'variant_dropped'` means a live
   * instance's current variant is absent from the new definition;
   * `'action_dropped'` means the new definition drops an action the
   * current definition declares on that instance's variant (for example a
   * `detail` variant that only exists while its record does, and the user
   * just deleted that record); `'batch_in_flight'` means a command batch
   * was already queued or executing, so the instance snapshot this check
   * would scan cannot be trusted yet — retry once it settles. The
   * variant/action scan covers every instance in the command-processor
   * store, including instances not currently rendered as a tile. Branch on
   * `conflict.code`, not on `conflict.message` text, which this package is
   * free to reword.
   *
   * @throws `Error` if no Provider is mounted, if the vessel id is not
   * already registered, or if the definition fails validation — those are
   * caller mistakes, not recoverable states.
   *
   * @example
   * const titles = ['Sprint kickoff', 'Architecture review'];
   * const result = m.updateVessel({
   *   ...journalVessel,
   *   variants: Object.fromEntries(
   *     Object.entries(journalVessel.variants).map(([variantName, variant]) => [
   *       variantName,
   *       {
   *         ...variant,
   *         actions: variant.actions.map((action) =>
   *           action.name === 'openEntry' && action.parameters
   *             ? {
   *                 ...action,
   *                 parameters: action.parameters.map((parameter) =>
   *                   parameter.name === 'title'
   *                     ? { ...parameter, enum: titles }
   *                     : parameter,
   *                 ),
   *               }
   *             : action,
   *         ),
   *       },
   *     ]),
   *   ),
   * });
   * if (!result.ok) {
   *   switch (result.conflict.code) {
   *     case 'variant_dropped':
   *     case 'action_dropped':
   *       // A live instance would be stranded by this republish — skip it,
   *       // or surface a message and retry once the record exists again.
   *       break;
   *     case 'batch_in_flight':
   *       // A batch was already in flight — retry on the next render.
   *       break;
   *   }
   * }
   */
  updateVessel: <Id extends VesselIds<T>>(
    vessel: UpdateVesselPayload<T, Id>,
  ) => UpdateVesselResult;

  /**
   * Apply an extension to the instance, returning a new instance with the
   * extension's fields merged onto the public surface.
   *
   * The returned instance is fresh — calling `.with()` does not mutate the
   * receiver, so branched chains like
   * `const a = m.with(extA); const b = m.with(extB);` produce independent
   * instances that do not share each other's extension fields.
   *
   * Reserved keys (`vessels`, `Provider`, `Chart`, the hook surface,
   * `with`) are rejected at compile time. When two extensions in the same
   * chain define the same custom key, the later wins at runtime and a
   * one-shot `console.warn` flags the collision.
   *
   * @example
   * const analytics: MaelstromExtension<{ track: (event: string) => void }> = () => ({
   *   track: (event) => console.log('[analytics]', event),
   * });
   *
   * const m = createMaelstrom({ vessels }).with(analytics);
   * m.track('app:start');
   */
  with<NewExt extends ExtensionOutput>(
    ext: ExtensionRejectsReserved<NewExt>,
  ): MaelstromInstance<T, Ext & NewExt>;
}

/** Return type of createMaelstrom() — core fields plus any applied extensions. */
export type MaelstromInstance<
  T extends readonly AnyVesselEntry[],
  Ext extends ExtensionOutput = object,
> = MaelstromInstanceCore<T, Ext> & Ext;
