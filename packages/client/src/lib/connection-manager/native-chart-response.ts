import type {
  ChartRequestMessage,
  MaelstromResponse,
  MessageId,
  SessionId,
} from '@maelstrom-co/protocol';

import {
  chartRequestDiscards,
  type EngineConnector,
} from './connector.types.js';

type ChartSend = {
  id: MessageId;
  sessionId: SessionId;
  active: boolean;
  bound: boolean;
};

type Delivery = {
  owner: ChartSend | undefined;
  response: MaelstromResponse;
  layout: MaelstromResponse['layout'];
  plan: MaelstromResponse['executionPlan'];
  terminal: Promise<unknown>;
  claimable: boolean;
};

const sendProvenance = Symbol('Chart send provenance');
type LocalChartRequest = ChartRequestMessage & { [sendProvenance]?: object };
const sends = new WeakMap<object, ChartSend>();
// A copy that drops provenance is attributable only while entering the same
// connector synchronously.
let invocation: { connector: EngineConnector; send: ChartSend } | undefined;
const responses = new WeakMap<MaelstromResponse, Delivery>();
const terminals = new WeakMap<object, Delivery>();
const batches = new WeakMap<
  MaelstromResponse['layout'],
  WeakMap<MaelstromResponse['executionPlan'], Delivery>
>();

export function beginChartSend(message: ChartRequestMessage) {
  const send = {
    id: message.id,
    sessionId: message.sessionId,
    active: true,
    bound: false,
  };
  const token = Object.freeze({});
  sends.set(token, send);
  // Spreads carry the opaque token. Wire encoding ignores symbol keys.
  Object.defineProperty(message, sendProvenance, {
    value: token,
    enumerable: true,
  });
  return {
    process: (connector: EngineConnector) => {
      const previous = invocation;
      invocation = { connector, send };
      try {
        return connector.process(message);
      } finally {
        invocation = previous;
      }
    },
    claim: (response: MaelstromResponse) => claimResponse(send, response),
    release: () => {
      send.active = false;
    },
  };
}

export function nativeChartSendOwner(
  message: LocalChartRequest,
  connector: EngineConnector,
): ChartSend | undefined {
  const token = message[sendProvenance];
  const local =
    invocation?.connector === connector ? invocation.send : undefined;
  const send = token === undefined ? local : sends.get(token);
  if (
    token !== undefined &&
    (!send || (invocation && invocation.send !== send))
  )
    throw new Error('Native Chart request belongs to another send');
  if (!send) return undefined;
  if (!send.active) throw new Error('Native Chart request is no longer active');
  if (send.id !== message.id || send.sessionId !== message.sessionId)
    throw new Error('Native Chart request correlation changed before send');
  if (send.bound)
    throw new Error('Native Chart request already owns an exchange');
  send.bound = true;
  return send;
}

export function trackNativeChartResponse(
  owner: ChartSend | undefined,
  response: MaelstromResponse,
  terminal: Promise<unknown>,
): void {
  const { layout, executionPlan: plan } = response;
  const delivery = { owner, response, layout, plan, terminal, claimable: true };
  responses.set(response, delivery);
  terminals.set(terminal, delivery);
  let plans = batches.get(layout);
  if (!plans) {
    plans = new WeakMap();
    batches.set(layout, plans);
  }
  plans.set(plan, delivery);
}

export function closeNativeChartResponse(response: MaelstromResponse): void {
  const delivery = responses.get(response);
  if (delivery) delivery.claimable = false;
}

export function nativeChartResponseSource(
  response: MaelstromResponse,
): MaelstromResponse {
  return responses.get(response)?.response ?? response;
}

function claimResponse(
  send: ChartSend,
  response: MaelstromResponse,
): MaelstromResponse {
  const terminal = Object.getOwnPropertyDescriptor(
    response,
    'agentResult',
  )?.value;
  const delivery =
    responses.get(response) ??
    terminals.get(terminal) ??
    batches.get(response.layout)?.get(response.executionPlan);
  if (response.requestId !== send.id) {
    if (delivery?.owner === send && delivery.claimable)
      chartRequestDiscards.get(delivery.response)?.();
    throw new Error('Chart response requestId does not match the request');
  }
  if (!delivery) return response;

  const { owner, response: original, layout, plan } = delivery;
  if (
    owner !== send ||
    !delivery.claimable ||
    original.requestId !== send.id ||
    response.layout !== layout ||
    response.executionPlan !== plan
  ) {
    if (owner === send && delivery.claimable)
      chartRequestDiscards.get(original)?.();
    throw new Error('Native Chart response does not belong to this request');
  }

  delivery.claimable = false;
  if (response === original) return response;

  const forwarded = Object.defineProperty({ ...response }, 'agentResult', {
    value: delivery.terminal,
  });
  responses.set(response, delivery);
  responses.set(forwarded, delivery);
  return forwarded;
}
