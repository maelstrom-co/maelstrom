import {
  sameFrontendJson,
  type WorkspaceApplication,
  WorkspaceApplicationSchema,
} from '@maelstrom-co/agui-protocol';
import {
  type ChartRequest,
  getVisibleInstanceIds,
  type MaelstromResponse,
  tilingLeafInstanceId,
} from '@maelstrom-co/protocol';
import { z } from 'zod';

import {
  applyRecordCommand,
  emptyRecords,
  type RecordCommand,
  RecordCommandSchema,
  type Records,
} from '../records';
import type { PlanStorage } from './plan-storage';
import { validateWorkspacePlan } from './plan-validation';

export interface NativeAdmission {
  sessionId: string;
  runId: string;
  inputId: string;
  turnId: string;
  changeId: string;
  callId: string;
  reasonId: string;
  expected: RecordCommand;
}

export class WorkspacePlanRefused extends Error {}

const pureActions = new Set([
  'calendar.showMonth',
  'calendar.showWeek',
  'calendar.showDay',
  'weather.showCurrent',
  'weather.showHourly',
  'weather.showWeekly',
  'labs.showList',
  'labs.showTrends',
]);
const localActions = new Set([
  'journal.openEntry',
  'journal.backToList',
  'map.showOverview',
  'map.showRoute',
  'map.focusLocation',
  'weather.setLocation',
  'labs.selectMarker',
]);
const recordKinds: Record<string, RecordCommand['kind']> = {
  'journal.createEntry': 'journal.create',
  'journal.writeContent': 'journal.append',
  'tasks.addTask': 'task.create',
  'tasks.removeTask': 'task.remove',
  'tasks.checkTask': 'task.check',
  'tasks.uncheckTask': 'task.check',
  'tasks.addSubtask': 'task.addSubtask',
  'calendar.addEvent': 'calendar.create',
  'calendar.removeEvent': 'calendar.remove',
  'calendar.moveEvent': 'calendar.move',
};

export interface IssuedPlan {
  bindingId?: string;
  response: MaelstromResponse;
  request: ChartRequest;
  toolCallId?: string;
  effect?: { index: number; command?: RecordCommand; allocatedId: string };
  receipt?: { records: Records; recordId: string };
  settled: boolean;
  accepted?: { application: WorkspaceApplication; observation: ChartRequest };
  native?: NativeAdmission & { confirmed?: true };
}

export class IssuedPlans {
  private records = emptyRecords();
  private plans = new Map<string, IssuedPlan>();
  private current?: string;
  private stopped = false;
  private bindingId?: string;

  constructor(private readonly storage?: PlanStorage) {
    if (!storage) return;
    const saved = storage.load();
    this.records = structuredClone(saved.records);
    this.plans = new Map(
      saved.plans.map((plan) => [
        plan.response.requestId,
        structuredClone(plan),
      ]),
    );
    this.stopped = true;
  }

  private persist(plan: IssuedPlan, records?: Records) {
    try {
      this.storage?.commit(
        structuredClone(plan),
        records && structuredClone(records),
      );
    } catch (error) {
      this.stopped = true;
      throw error;
    }
  }

  snapshot() {
    return structuredClone(this.records);
  }

  review() {
    return [...this.plans.values()].map((plan) => ({
      requestId: plan.response.requestId,
      toolCallId: plan.toolCallId,
      status:
        plan.accepted || plan.native?.confirmed
          ? 'confirmed'
          : plan.receipt
            ? 'committed-unconfirmed'
            : 'issued-unconfirmed',
      recordId: plan.receipt?.recordId,
    }));
  }

  stop() {
    this.stopped = true;
  }

  reconcile(bindingId?: string) {
    this.current = undefined;
    this.stopped = false;
    this.bindingId = bindingId;
  }

  issue(
    response: MaelstromResponse,
    request: ChartRequest,
    tool?: {
      id: string;
      intent: string;
      expectedMutation?: RecordCommand | null;
      allowViewInsteadOfWrite?: boolean;
    },
  ) {
    if (this.stopped || this.current || this.plans.has(response.requestId))
      throw new Error('Workspace plan cannot be issued.');
    const intents = request.context.updateReasons.filter(
      (reason) => reason.type === 'user_intent',
    );
    if (
      tool
        ? intents.length !== 1 || intents[0].intent !== tool.intent
        : intents.length !== 0
    )
      throw new Error('Request intent does not match its tool admission.');
    let issued: IssuedPlan;
    try {
      issued = this.candidate(response, request, tool !== undefined, tool?.id);
      if (tool?.expectedMutation !== undefined) {
        const command = issued.effect?.command;
        if (
          (command
            ? tool.expectedMutation === null ||
              !sameCommand(command, tool.expectedMutation)
            : tool.expectedMutation !== null &&
              !tool.allowViewInsteadOfWrite) ||
          (issued.effect?.command && issued.effect.index > 255)
        )
          throw new Error('Plan did not match the declared operation.');
      }
    } catch (error) {
      if (tool?.expectedMutation === undefined) throw error;
      throw new WorkspacePlanRefused('Plan was refused before application.');
    }
    this.save(issued);
  }

  issueNative(
    bindingId: string,
    response: MaelstromResponse,
    request: ChartRequest,
    native?: NativeAdmission,
  ) {
    if (this.bindingId !== bindingId)
      throw new Error('Workspace binding changed.');
    const issued = this.candidate(response, request, true);
    const command = issued.effect?.command;
    if (!native) {
      if (command) throw new Error('Unexpected record operation.');
      return;
    }
    if (
      this.stopped ||
      this.current ||
      this.plans.has(response.requestId) ||
      (command?.kind !== 'journal.create' &&
        command?.kind !== 'journal.append') ||
      !issued.effect ||
      issued.effect.index > 255 ||
      !sameCommand(command, native.expected)
    )
      throw new Error('Native record operation was not authorized.');
    issued.native = structuredClone(native);
    this.save(issued);
  }

  private candidate(
    response: MaelstromResponse,
    request: ChartRequest,
    allowEffects: boolean,
    toolCallId?: string,
  ): IssuedPlan {
    const issues = validateWorkspacePlan({ request, response });
    if (issues.length)
      throw new Error(issues.map(({ message }) => message).join(' '));
    const issued: IssuedPlan = {
      bindingId: this.bindingId,
      response: structuredClone(response),
      request: structuredClone(request),
      toolCallId,
      settled: false,
    };
    for (const [index, action] of response.executionPlan.entries()) {
      const vessel =
        response.layout?.type === 'tiling'
          ? response.layout.instances.find(
              ({ instanceId }) => instanceId === action.instanceId,
            )?.vesselId
          : request.instances.find(
              ({ instanceId }) => instanceId === action.instanceId,
            )?.vesselId;
      const name = `${vessel}.${action.action}`;
      if (pureActions.has(name)) continue;
      if (!allowEffects)
        throw new Error(
          'Automatic requests cannot perform application effects.',
        );
      if (issued.effect)
        throw new Error(
          'Dependent effects require separate workspace tool calls.',
        );
      const kind = recordKinds[name];
      if (!kind && !localActions.has(name))
        throw new Error('Unsupported application Action.');
      const params = action.params ?? {};
      const command = kind
        ? RecordCommandSchema.parse({
            ...params,
            kind,
            target: { id: params.id, version: params.version },
            ...(kind === 'task.check'
              ? { done: action.action === 'checkTask' }
              : {}),
            ...(kind === 'task.addSubtask'
              ? { title: params.subtaskTitle }
              : {}),
          })
        : undefined;
      const allocatedId = crypto.randomUUID();
      if (command) applyRecordCommand(this.records, command, () => allocatedId);
      if (name === 'journal.openEntry') {
        const target = z
          .object({ id: z.string(), version: z.number().int().positive() })
          .parse(params);
        if (
          !this.records.journal.some(
            ({ id, version }) => id === target.id && version === target.version,
          )
        )
          throw new Error('Journal observation is stale.');
      }
      issued.effect = { index, command, allocatedId };
    }
    return issued;
  }

  private save(issued: IssuedPlan) {
    this.persist(issued);
    this.plans.set(issued.response.requestId, issued);
    this.current = issued.response.requestId;
  }

  finishNative(
    bindingId: string,
    requestId: string,
    admission: NativeAdmission,
    status: 'unsent' | 'applied' | 'failed' | 'unknown',
  ) {
    if (this.bindingId !== bindingId || this.current !== requestId)
      throw new Error('Native operation belongs to a retired binding.');
    try {
      if (status === 'unknown') {
        this.stop();
        return;
      }
      const issued = this.plans.get(requestId);
      const stored = this.storage
        ? this.storage
            .load()
            .plans.find((plan) => plan.response.requestId === requestId)
        : issued;
      if (
        !stored?.native ||
        stored.bindingId !== bindingId ||
        stored.settled ||
        !issued?.effect?.command ||
        !stored.effect?.command ||
        stored.effect.index !== issued.effect.index ||
        stored.effect.allocatedId !== issued.effect.allocatedId ||
        stored.native.sessionId !== admission.sessionId ||
        stored.native.runId !== admission.runId ||
        stored.native.inputId !== admission.inputId ||
        stored.native.turnId !== admission.turnId ||
        stored.native.changeId !== admission.changeId ||
        stored.native.callId !== admission.callId ||
        stored.native.reasonId !== admission.reasonId ||
        !sameCommand(stored.native.expected, admission.expected) ||
        !sameCommand(stored.effect.command, admission.expected)
      )
        throw new Error('Native operation does not match its admission.');
      if (
        (status === 'unsent' || status === 'failed') &&
        !stored.receipt &&
        !issued.receipt
      ) {
        this.persist({ ...stored, settled: true });
        issued.settled = true;
        return;
      }
      if (this.stopped || status !== 'applied' || !stored.receipt)
        throw new Error('Native record operation is not confirmed.');

      const command = admission.expected;
      if (
        command.kind !== 'journal.create' &&
        command.kind !== 'journal.append'
      )
        throw new Error('Unsupported native record operation.');
      const id =
        command.kind === 'journal.create'
          ? stored.effect.allocatedId
          : command.target.id;
      const version =
        command.kind === 'journal.create' ? 1 : command.target.version + 1;
      const record = stored.receipt.records.journal.find(
        (entry) => entry.id === id,
      );
      if (
        stored.receipt.recordId !== id ||
        record?.version !== version ||
        (command.kind === 'journal.create'
          ? record.title !== command.title ||
            record.date !== command.date ||
            record.content !== ''
          : record.content !== command.text &&
            !record.content.endsWith(`\n${command.text}`))
      )
        throw new Error('Stored record receipt does not match the operation.');
      const native = { ...stored.native, confirmed: true } as const;
      this.persist({ ...stored, settled: true, native });
      issued.settled = true;
      issued.native = native;
      return { recordId: record.id, version: record.version };
    } catch (error) {
      this.stop();
      throw error;
    } finally {
      this.current = undefined;
    }
  }

  execute(requestId: string, index: number, bindingId = this.bindingId) {
    const plan = this.plans.get(requestId);
    if (
      bindingId !== this.bindingId ||
      (bindingId !== undefined && this.stopped)
    )
      throw new Error('Record operation was not issued for this binding.');
    // Reconciliation allows an external receipt lookup from the current
    // binding. A native receipt belongs only to the generation that issued it.
    if (
      plan?.effect?.index === index &&
      plan.effect.command &&
      plan.receipt &&
      (!plan.native || plan.bindingId === bindingId)
    )
      return structuredClone(plan.receipt);
    if (
      this.stopped ||
      this.current !== requestId ||
      !plan ||
      plan.bindingId !== bindingId ||
      plan.settled ||
      plan.effect?.index !== index ||
      !plan.effect.command
    )
      throw new Error('Record operation was not issued for this binding.');
    const result = applyRecordCommand(
      this.records,
      plan.effect.command,
      () => plan.effect?.allocatedId ?? crypto.randomUUID(),
    );
    this.persist({ ...plan, receipt: result }, result.records);
    this.records = result.records;
    plan.receipt = structuredClone(result);
    return structuredClone(result);
  }

  settle(requestId: string, status: string, toolCallId?: string) {
    const plan = this.checkSettlement(requestId, status, toolCallId);
    this.persist({ ...plan, settled: true });
    plan.settled = true;
    this.current = undefined;
  }

  private checkSettlement(
    requestId: string,
    status: string,
    toolCallId?: string,
  ) {
    const plan = this.plans.get(requestId);
    if (
      this.stopped ||
      this.current !== requestId ||
      !plan ||
      plan.settled ||
      plan.native ||
      plan.toolCallId !== toolCallId
    ) {
      this.stop();
      throw new Error('Application settlement does not match the issued plan.');
    }
    if (status !== 'applied' || (plan.effect?.command && !plan.receipt)) {
      this.stop();
      throw new Error('Application effects are not confirmed.');
    }
    return plan;
  }

  confirmed(requestId: string, toolCallId: string) {
    const plan = this.plans.get(requestId);
    if (
      this.stopped ||
      !plan?.settled ||
      !this.bindingId ||
      plan.bindingId !== this.bindingId ||
      !plan.accepted ||
      plan.toolCallId !== toolCallId
    )
      throw new Error('Tool application is not confirmed.');
    return structuredClone(plan);
  }

  confirmedExternal(
    requestId: string,
    toolCallId: string,
    expected: RecordCommand | null,
  ) {
    const live = this.confirmed(requestId, toolCallId);
    const stored = this.storage
      ? this.storage
          .load()
          .plans.find((plan) => plan.response.requestId === requestId)
      : live;
    const effect = stored?.effect;
    if (
      !stored?.accepted ||
      !stored.settled ||
      stored.native ||
      stored.bindingId !== this.bindingId ||
      stored.toolCallId !== toolCallId ||
      !sameFrontendJson(stored, live)
    )
      throw new Error('Stored application does not match its binding.');
    if (expected === null) {
      if (effect?.command || stored.receipt)
        throw new Error('Unexpected stored operation.');
      return {
        effect: 'view' as const,
        screen: stored.accepted.application.chart.instances,
      };
    }
    const receipt = stored.receipt;
    if (
      !effect?.command ||
      !receipt ||
      !sameCommand(effect.command, expected) ||
      !stored.accepted.application.actions[effect.index]?.succeeded ||
      !Number.isInteger(effect.index) ||
      effect.index < 0 ||
      effect.index > 255
    )
      throw new Error('Stored operation was not confirmed.');
    const recordId =
      'target' in expected ? expected.target.id : effect.allocatedId;
    const records = expected.kind.startsWith('journal.')
      ? receipt.records.journal
      : expected.kind.startsWith('task.')
        ? receipt.records.tasks
        : receipt.records.calendar;
    const record = records.find(({ id }) => id === recordId);
    const deleted =
      expected.kind === 'task.remove' || expected.kind === 'calendar.remove';
    const version = 'target' in expected ? expected.target.version + 1 : 1;
    if (
      receipt.recordId !== recordId ||
      (deleted ? record !== undefined : record?.version !== version)
    )
      throw new Error('Stored record identity or version does not match.');
    return {
      effect: 'write' as const,
      screen: stored.accepted.application.chart.instances,
      evidence: deleted
        ? { recordId, deleted: true as const }
        : { recordId, version },
    };
  }

  refuseApplication(application: WorkspaceApplication, toolCallId: string) {
    const requestId = application.correlation.requestId;
    const plan = this.plans.get(requestId);
    if (
      application.status !== 'failed' ||
      application.actions.length !== 0 ||
      this.stopped ||
      this.current !== requestId ||
      !plan ||
      plan.native ||
      plan.bindingId !== this.bindingId ||
      plan.toolCallId !== toolCallId ||
      plan.receipt ||
      plan.settled ||
      this.storage
        ?.load()
        .plans.find((entry) => entry.response.requestId === requestId)?.receipt
    )
      return false;
    this.persist({ ...plan, settled: true });
    plan.settled = true;
    this.current = undefined;
    return true;
  }

  accept(
    application: WorkspaceApplication,
    observation: ChartRequest,
    toolCallId?: string,
  ) {
    const requestId = application.correlation.requestId;
    const plan = this.plans.get(requestId);
    const expected = plan?.response.executionPlan;
    const retained = new Set(
      observation.instances.map(({ instanceId }) => instanceId),
    );
    const visible = new Set(
      [...getVisibleInstanceIds(observation.layout)].filter((id) =>
        retained.has(id),
      ),
    );
    const layout = observation.layout;
    const projection = WorkspaceApplicationSchema.shape.chart.parse({
      instances: observation.instances
        .filter(({ instanceId }) => visible.has(instanceId))
        .map(({ instanceId, vesselId, variant }) => ({
          instanceId,
          vesselId,
          variant,
        })),
      layout:
        layout.type === 'tiling'
          ? {
              ...layout,
              tree: layout.tree.map((token) => {
                const id = tilingLeafInstanceId(token);
                return id === null || visible.has(id) ? token : null;
              }),
              instances: layout.instances.filter(({ instanceId }) =>
                visible.has(instanceId),
              ),
            }
          : {
              ...layout,
              positions: layout.positions.filter(({ instanceId }) =>
                visible.has(instanceId),
              ),
            },
      layoutMode: observation.context.layoutMode,
      chartDimensions: observation.context.chartDimensions,
    });
    if (
      !expected ||
      expected.length !== application.actions.length ||
      application.actions.some(
        (action, index) =>
          !action.succeeded ||
          action.instanceId !== expected[index].instanceId ||
          action.action !== expected[index].action,
      ) ||
      JSON.stringify(projection) !== JSON.stringify(application.chart)
    ) {
      this.stop();
      throw new Error(
        'Canonical settlement evidence does not match the issued plan.',
      );
    }
    this.checkSettlement(requestId, application.status, toolCallId);
    const accepted = structuredClone({ application, observation });
    this.persist({ ...plan, settled: true, accepted });
    plan.settled = true;
    plan.accepted = accepted;
    this.current = undefined;
  }
}

function sameCommand(left: RecordCommand, right: RecordCommand) {
  return (
    JSON.stringify(RecordCommandSchema.parse(left)) ===
    JSON.stringify(RecordCommandSchema.parse(right))
  );
}
