import type {
  ChartRequestMessage,
  MaelstromResponse,
  MessageId,
} from '@maelstrom-co/protocol';
import { toError } from '@maelstrom-co/protocol';
import { Store } from '@tanstack/store';

import {
  coalescedFlushError,
  type EngineConnector,
} from '../connection-manager/connector.types.js';
import { beginChartSend } from '../connection-manager/native-chart-response.js';
import { Logger } from '../utils/logger.js';
import type { EventSubscriber } from '../utils/typed-emitter.js';
import { TypedEmitter } from '../utils/typed-emitter.js';
import type { RequestCoordinatorOptions } from './request-coordinator.types.js';

/** Observable state for the request stream and latest successful response. */
export interface RequestCoordinatorState {
  /**
   * Set at each {@link RequestCoordinator.send} start and cleared when that call
   * settles. Callers must not overlap sends because this flag is not
   * reference-counted.
   */
  isProcessing: boolean;
  /** Most recently completed successful response; failures retain the prior value. */
  lastResponse: MaelstromResponse | null;
}

type FlushResolver = {
  resolve: (value: MaelstromResponse | null) => void;
  reject: (error: Error) => void;
};

/**
 * Event payloads emitted by RequestCoordinator.
 */
export type RequestCoordinatorEvents = {
  /** A transport-independent request begins. */ processing_started: {
    /** Correlation identity from the request envelope. */ requestId: MessageId;
    /** Request content; diagnostic consumers retain it only during explicit capture. */ message: ChartRequestMessage;
    /** Local monotonic start time. */ timestamp: number;
  };
  /** Transport receipt, independent of client application outcome. */ processing_completed: {
    /** Correlation identity from the request envelope. */ requestId: MessageId;
    /** Received Engine decision. */ response: MaelstromResponse;
    /** Local round-trip duration. */ durationMs: number;
    /** Local monotonic receipt time. */ timestamp: number;
  };
  /** A live request failed before transport completion. */ error: {
    /** Original transport failure. */ error: Error;
    /** Failed request identity. */ requestId: MessageId;
    /** Local elapsed request duration. */ durationMs: number;
    /** Local monotonic error time. */ timestamp: number;
  };
};

/**
 * Manages the request lifecycle: sending requests, tracking in-flight state,
 * emitting processing events, and coordinating flush promises.
 *
 * @example
 * ```ts
 * const coordinator = new RequestCoordinator(connector);
 * coordinator.events.on('processing_completed', (e) => console.log(`Done in ${e.durationMs}ms`));
 *
 * const response = await coordinator.send(envelope);
 * ```
 */
export class RequestCoordinator {
  #connector: EngineConnector;
  readonly #emitter = new TypedEmitter<RequestCoordinatorEvents>();
  readonly events: EventSubscriber<RequestCoordinatorEvents> = this.#emitter;
  readonly #logger: Logger;
  readonly store: Store<RequestCoordinatorState>;

  #flushResolvers: FlushResolver[] = [];
  #isDisposed = false;

  constructor(
    connector: EngineConnector,
    options: RequestCoordinatorOptions = {},
  ) {
    this.#connector = connector;
    this.#logger = new Logger(options.debug ?? false, 'RequestCoordinator');
    this.store = new Store<RequestCoordinatorState>({
      isProcessing: false,
      lastResponse: null,
    });
  }

  get isProcessing(): boolean {
    return this.store.state.isProcessing;
  }

  get lastResponse(): MaelstromResponse | null {
    return this.store.state.lastResponse;
  }

  /**
   * Point subsequent requests at a different connector. In-flight requests
   * are unaffected — the transport has no cancellation — so the caller is
   * responsible for discarding any response that arrives from the old one.
   *
   * @internal Intended to be driven only by `Orchestrator.setConnector`,
   * which is what keeps every copy of the connector reference in step.
   * Calling this directly leaves the Orchestrator's in-flight responses
   * unfenced, because its epoch will not have advanced.
   */
  setConnector(next: EngineConnector): void {
    this.#connector = next;
  }

  /**
   * Send a request and preserve its transport outcome for the caller.
   * Failures received after disposal no longer report a live request error.
   */
  async send(message: ChartRequestMessage): Promise<MaelstromResponse> {
    if (this.#isDisposed) throw new Error('RequestCoordinator is disposed');
    const outgoing = { ...message };
    const requestId = outgoing.id;
    this.store.setState((s) => ({ ...s, isProcessing: true }));
    const startTime = performance.now();

    this.#emitter.emit('processing_started', {
      requestId,
      message: { ...message },
      timestamp: startTime,
    });

    const send = beginChartSend(outgoing);
    try {
      this.#logger.info(`Sending request ${requestId}`);
      const response = send.claim(await send.process(this.#connector));
      this.#logger.info(`Received response for ${requestId}`);

      this.store.setState((s) => ({ ...s, lastResponse: response }));

      this.#emitter.emit('processing_completed', {
        requestId,
        response,
        durationMs: performance.now() - startTime,
        timestamp: performance.now(),
      });

      return response;
    } catch (err) {
      const error = toError(err);
      if (!this.#isDisposed) {
        this.#logger.error(`Request ${requestId} failed: ${error.message}`);

        this.#emitter.emit('error', {
          error,
          requestId,
          durationMs: performance.now() - startTime,
          timestamp: performance.now(),
        });
      }

      throw error;
    } finally {
      send.release();
      this.store.setState((s) => ({ ...s, isProcessing: false }));
    }
  }

  /**
   * Returns a promise that settles when the next response arrives or the
   * next flush failure occurs. Use this to await an in-flight request when
   * `isProcessing` is true and you want to coalesce with it.
   *
   * Resolves to `null` rather than a response when the in-flight request it
   * was coalescing with turns out to have been superseded (see
   * {@link resolveFlushPromises}) — mirroring the `null` a caller already
   * gets back from `flushUpdates()` when there was nothing to report.
   */
  queueFlush(): Promise<MaelstromResponse | null> {
    return new Promise((resolve, reject) => {
      this.#flushResolvers.push({ resolve, reject });
    });
  }

  /**
   * Resolves all queued flush promises and clears the queue.
   *
   * Pass `null` when the request they were coalescing with was discarded
   * (e.g. fenced out by a connector swap) rather than actually applied —
   * resolving with the discarded response itself would hand callers a
   * layout that was never dispatched, and every fenced call site must
   * settle these promises somehow or they hang until an unrelated later
   * request happens to resolve them with an irrelevant response.
   */
  resolveFlushPromises(response: MaelstromResponse | null): void {
    this.takeFlushResolvers()(response);
  }

  /** @internal Claims the waiters currently coalesced with a delivered response. */
  takeFlushResolvers(): (response: MaelstromResponse | null) => void {
    let waiters = this.#flushResolvers;
    this.#flushResolvers = [];
    return (response) => {
      const claimed = waiters;
      waiters = [];
      for (const { resolve } of claimed) resolve(response);
    };
  }

  /**
   * Rejects all queued flush promises and clears the queue. Called when a
   * flush fails before a response is available. The caller is responsible
   * for logging if the error has not already been logged upstream — this
   * method does not log.
   */
  rejectFlushPromises(error: Error): void {
    const waiters = this.#flushResolvers;
    this.#flushResolvers = [];
    if (waiters.length === 0) return;
    const failure = coalescedFlushError(error);
    for (const { reject } of waiters) {
      reject(failure);
    }
  }

  /**
   * Retire request error reporting and reject queued flush promises.
   * Outstanding sends still settle with their transport outcome; this method
   * does not disconnect the transport.
   */
  dispose(): void {
    if (this.#isDisposed) return;

    this.#isDisposed = true;

    for (const { reject } of this.#flushResolvers) {
      reject(new Error('RequestCoordinator disposed'));
    }
    this.#flushResolvers = [];

    this.#emitter.dispose();
    this.#logger.info('Disposed RequestCoordinator');
  }
}
