/** @internal Canonical connection-local correlation, never authority or token identity. */
export function isReplacementExchangeId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[1-9][0-9]{0,15}$/.test(value) &&
    Number.isSafeInteger(Number(value))
  );
}

/** @internal A null next value permanently exhausts this connection capture. */
export function reserveReplacementExchangeId(next: number | null): Readonly<{
  exchangeId: string;
  next: number | null;
}> | null {
  if (next === null || !Number.isSafeInteger(next) || next < 1) return null;
  return Object.freeze({
    exchangeId: String(next),
    next: next === Number.MAX_SAFE_INTEGER ? null : next + 1,
  });
}
