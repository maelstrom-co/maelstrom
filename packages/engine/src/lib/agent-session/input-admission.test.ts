import { expect, test } from 'bun:test';

import {
  AGENT_WIRE_VERSION,
  type AgentChartRequestInput,
  type AgentUtteranceInput,
  MessageId,
} from '@maelstrom-co/protocol';

import { makeTilingRequest } from '../__test-helpers__/fixtures.js';
import {
  createInputAdmission,
  maxPendingInputs,
  maxRememberedInputIds,
} from './input-admission.js';

const utterance = (inputId: string): AgentUtteranceInput => ({
  type: 'utterance',
  version: AGENT_WIRE_VERSION,
  inputId: MessageId(inputId),
  text: 'Keep my calendar visible',
  source: 'text',
  chart: makeTilingRequest(),
});

const acknowledgement = {
  type: 'ui_applied',
  acknowledgmentId: MessageId('ack-1'),
  status: 'applied',
  version: AGENT_WIRE_VERSION,
  changeId: 'change-1',
  chart: makeTilingRequest(),
  actionOutcomes: [],
};

const idle = () => ({ pendingInputs: 0 });
const full = () => ({ pendingInputs: maxPendingInputs });

function chartWithProp(value: unknown): AgentChartRequestInput {
  const request = makeTilingRequest();
  return {
    type: 'chart_request',
    version: AGENT_WIRE_VERSION,
    inputId: MessageId('chart-with-prop'),
    request: {
      ...request,
      vessels: request.vessels.map((vessel) => ({
        ...vessel,
        variants: Object.fromEntries(
          Object.entries(vessel.variants).map(([name, variant]) => [
            name,
            { ...variant, props: { ...variant.props, value } },
          ]),
        ),
      })),
    },
  };
}

test.each([
  ['buffer', () => new SharedArrayBuffer(8)],
  [
    'nested view',
    () =>
      new Map([['bytes', new Set([new Uint8Array(new SharedArrayBuffer(8))])]]),
  ],
  [
    'WebAssembly memory',
    () => new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true }),
  ],
] as const)(
  'shared %s is refused before its Chart ID is remembered',
  (_label, makeValue) => {
    const admission = createInputAdmission();
    const chart = chartWithProp(makeValue());
    expect(admission.admit(chart, idle)).toMatchObject({
      kind: 'rejected',
      event: {
        code: 'invalid_input',
        inputId: chart.inputId,
        error: 'The Chart request must not contain shared memory.',
      },
    });
    const privateChart = chartWithProp(Uint8Array.of(1, 2, 3));
    expect(admission.admit(privateChart, idle).kind).toBe('run');
    expect(admission.admit(privateChart, idle)).toEqual({
      kind: 'ignored',
      inputId: chart.inputId,
    });
  },
);

test('admission preserves cycles, collection references and private view offsets', () => {
  const bytes = Uint8Array.of(1, 2, 3);
  const view = new DataView(bytes.buffer, 1);
  const graph = { bytes, view, lookup: new Map([[bytes, new Set([view])]]) };
  const cyclic = { ...graph, self: graph };
  cyclic.self = cyclic;
  const admission = createInputAdmission();
  const admitted = admission.admit(chartWithProp(cyclic), idle);
  if (admitted.kind !== 'run' || admitted.input.type !== 'chart_request')
    throw new Error('Expected Chart admission');
  const value = Object.values(admitted.input.request.vessels[0]!.variants)[0]!
    .props.value as typeof cyclic;
  expect(value.self).toBe(value);
  expect(value.lookup.get(value.bytes)?.has(value.view)).toBe(true);
  expect(value.view.buffer).toBe(value.bytes.buffer);
  expect(value.view.byteOffset).toBe(1);
  bytes[1] = 99;
  expect(value.view.getUint8(0)).toBe(2);
});

test('a valid Chart request admits only if the connection is still idle at commit', () => {
  const admission = createInputAdmission();
  const chart: AgentChartRequestInput = {
    type: 'chart_request',
    version: AGENT_WIRE_VERSION,
    inputId: MessageId('chart'),
    request: makeTilingRequest(),
  };
  let pendingInputs = 0;
  const readState = () => ({ pendingInputs: pendingInputs++ });
  expect(admission.admit(chart, readState)).toMatchObject({
    kind: 'rejected',
    event: { code: 'connection_busy', inputId: 'chart' },
  });
  expect(admission.admit(chart, idle)).toEqual({ kind: 'run', input: chart });
  expect(admission.admit(chart, idle)).toEqual({
    kind: 'ignored',
    inputId: chart.inputId,
  });
});

test('an utterance is admitted once and its repeat is ignored with the repeated input id', () => {
  const admission = createInputAdmission();
  expect(admission.admit(utterance('input-1'), idle)).toEqual({
    kind: 'run',
    input: utterance('input-1'),
  });
  expect(admission.admit(utterance('input-1'), idle)).toEqual({
    kind: 'ignored',
    inputId: MessageId('input-1'),
  });
});

test('an acknowledgement is decoded without being remembered or counted against capacity', () => {
  const admission = createInputAdmission();
  expect(admission.admit(acknowledgement, full)).toMatchObject({
    kind: 'acknowledgement',
    input: { type: 'ui_applied', changeId: 'change-1' },
  });
  expect(admission.admit(acknowledgement, full).kind).toBe('acknowledgement');
});

test('undecodable input is rejected with its input id only when that id is itself valid', () => {
  const admission = createInputAdmission();
  expect(
    admission.admit({ type: 'unknown', inputId: 'bad-input' }, idle),
  ).toEqual({
    kind: 'rejected',
    event: {
      type: 'error',
      version: AGENT_WIRE_VERSION,
      inputId: MessageId('bad-input'),
      code: 'invalid_input',
      error: 'Invalid Agent Session input.',
    },
  });
  for (const raw of [null, 'text', { type: 'unknown', inputId: 42 }])
    expect(admission.admit(raw, idle)).toStrictEqual({
      kind: 'rejected',
      event: {
        type: 'error',
        version: AGENT_WIRE_VERSION,
        code: 'invalid_input',
        error: 'Invalid Agent Session input.',
      },
    });
});

test('a full queue rejects an utterance without remembering it, so it can be sent again', () => {
  const admission = createInputAdmission();
  expect(admission.admit(utterance('input-33'), full)).toMatchObject({
    kind: 'rejected',
    event: {
      inputId: 'input-33',
      code: 'queue_full',
      error: 'The connection already has 32 pending inputs.',
    },
  });
  expect(
    admission.admit(utterance('input-33'), () => ({
      pendingInputs: maxPendingInputs - 1,
    })).kind,
  ).toBe('run');
});

test('the input-id bound rejects new utterances but never forgets admitted ones', () => {
  const admission = createInputAdmission();
  for (let index = 0; index < maxRememberedInputIds - 1; index++)
    admission.admit(utterance(`remember-${index}`), idle);
  expect(admission.admit(utterance('last'), full).kind).toBe('rejected');
  expect(admission.admit(utterance('last'), idle).kind).toBe('run');
  expect(admission.admit(utterance('over'), idle)).toMatchObject({
    kind: 'rejected',
    event: {
      inputId: 'over',
      code: 'session_capacity',
      error: 'Open a new connection before sending more inputs.',
    },
  });
  expect(admission.admit(utterance('remember-0'), full)).toEqual({
    kind: 'ignored',
    inputId: MessageId('remember-0'),
  });
  expect(admission.admit(utterance('over'), full)).toMatchObject({
    kind: 'rejected',
    event: { code: 'queue_full' },
  });
});

test('forgetting releases every remembered input id', () => {
  const admission = createInputAdmission();
  admission.admit(utterance('input-1'), idle);
  admission.forget();
  expect(admission.admit(utterance('input-1'), idle).kind).toBe('run');
});
