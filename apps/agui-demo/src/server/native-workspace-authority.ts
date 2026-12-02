import type { ScreenChangeAuthorityFactory } from '@maelstrom-co/engine';
import { VesselSchema } from '@maelstrom-co/protocol';
import { z } from 'zod';

import { RecordCommandSchema } from '../records';
import {
  calendarVessel,
  journalVessel,
  labsVessel,
  mapVessel,
  tasksVessel,
  weatherVessel,
} from '../vessels/definitions';
import type { LocalWorkspaceHost } from './http-host';
import type { NativeAdmission } from './issued-plans';

const vessels = [
  calendarVessel,
  journalVessel,
  tasksVessel,
  weatherVessel,
  mapVessel,
  labsVessel,
].map((definition) => VesselSchema.parse(definition));
const [create, append] = RecordCommandSchema.options;
const expectedMutation = z.union([
  create.strict(),
  append.extend({ target: append.shape.target.strict() }).strict(),
  z.null(),
]);

export const nativeWorkspaceInstructions = [
  'Include referents.expectedMutation in every change_screen call, alongside any other referents.',
  'Use null for a view or any change without a saved record operation.',
  'For a new Journal entry use {"kind":"journal.create","title":"A title","date":"2026-11-09"}.',
  'For a Journal append use {"kind":"journal.append","target":{"id":"record ID","version":1},"text":"Text to append"}.',
  'Ask for only one write per model turn. Use the recordId and version from the previous applied applicationEvidence for a dependent write.',
  'If write evidence is unknown or missing, stop and ask the user to reconcile. Never repeat the write automatically.',
].join(' ');

export function nativeWorkspaceAuthority(
  principal: ReturnType<LocalWorkspaceHost['authenticateNativeWorkspace']>,
): ScreenChangeAuthorityFactory {
  return ({ user, sessionId, signal }) => {
    const { binding, isLive } = principal;
    if (user !== principal || sessionId !== binding.sessionId || !isLive())
      throw new Error('Workspace authorization required.');
    return {
      prepare({
        request,
        response,
        goals,
        willEmit,
        runId,
        inputId,
        turnId,
        changeId,
      }) {
        if (signal.aborted || !isLive())
          throw new Error('Workspace binding retired.');
        const declarations = goals.map((goal) =>
          expectedMutation.parse(goal.referents?.expectedMutation),
        );
        if (response.layout?.type !== 'tiling')
          throw new Error('Native workspace requires a tiling Layout.');
        for (const instance of response.layout.instances) {
          const vessel = vessels.find(({ id }) => id === instance.vesselId);
          if (!vessel || !Object.hasOwn(vessel.variants, instance.variant))
            throw new Error('Unknown workspace Vessel or Variant.');
        }
        const trustedRequest = { ...request, vessels };
        if (declarations.every((command) => command === null)) {
          binding.plans.issueNative(binding.id, response, trustedRequest);
          return;
        }
        const [goal] = goals;
        const [expected] = declarations;
        if (
          !willEmit ||
          !turnId ||
          goals.length !== 1 ||
          !expected ||
          goal.verdict !== 'planned'
        )
          throw new Error('A native write requires its own planned tool call.');
        const admission: NativeAdmission = {
          sessionId,
          runId,
          inputId,
          turnId,
          changeId,
          callId: goal.callId,
          reasonId: goal.reasonId,
          expected,
        };
        binding.plans.issueNative(
          binding.id,
          response,
          trustedRequest,
          admission,
        );
        return {
          callId: goal.callId,
          finish(status) {
            let terminalStatus: typeof status = 'unknown';
            try {
              if (isLive()) terminalStatus = status;
            } catch {
              // A failed live lookup still has to release the permit.
            }
            const evidence = binding.plans.finishNative(
              binding.id,
              response.requestId,
              admission,
              terminalStatus,
            );
            if (terminalStatus !== status)
              throw new Error(
                'Workspace binding retired before acknowledgment.',
              );
            return evidence;
          },
        };
      },
    };
  };
}
