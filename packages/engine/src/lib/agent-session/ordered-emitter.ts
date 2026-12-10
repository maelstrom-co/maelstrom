export interface OrderedEmitter<Event> {
  emit(...events: Event[]): void;
  emitDetached(event: Event): void;
  subscribe(listener: (event: Event) => void): () => void;
  isDelivering(): boolean;
  close(): void;
}

export interface OrderedEmitterOptions<Event> {
  readonly onDeliver?: (event: Event) => void;
}

export function createOrderedEmitter<Event>(
  options: OrderedEmitterOptions<Event> = {},
): OrderedEmitter<Event> {
  const listeners = new Set<(event: Event) => void>();
  const undelivered: { event: Event; detached?: true }[] = [];
  let delivering = false;
  let closed = false;
  const deliver = ({ event, detached }: (typeof undelivered)[number]) => {
    try {
      options.onDeliver?.(detached ? structuredClone(event) : event);
    } catch {
      /* A failing delivery hook cannot interrupt the emitter's caller or listeners. */
    }
    for (const listener of [...listeners]) {
      if (closed) return;
      try {
        swallowRejection(listener(detached ? structuredClone(event) : event));
      } catch {
        /* One listener cannot interrupt the emitter's caller or other listeners. */
      }
    }
  };
  const flush = () => {
    // An event emitted from inside a listener waits until every listener has seen the current one.
    if (delivering) return;
    delivering = true;
    try {
      while (!closed && undelivered.length > 0) {
        const entry = undelivered.shift();
        if (entry === undefined) break;
        deliver(entry);
      }
    } finally {
      delivering = false;
    }
  };
  return {
    emit(...events) {
      if (closed) return;
      undelivered.push(...events.map((event) => ({ event })));
      flush();
    },
    emitDetached(event) {
      if (closed) return;
      undelivered.push({ event, detached: true });
      flush();
    },
    subscribe(listener) {
      if (!closed) listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    isDelivering: () => delivering,
    close() {
      closed = true;
      listeners.clear();
      undelivered.length = 0;
    },
  };
}

function swallowRejection(result: unknown): void {
  if (
    result &&
    (typeof result === 'object' || typeof result === 'function') &&
    'then' in result
  )
    void Promise.resolve(result).catch(() => {});
}
