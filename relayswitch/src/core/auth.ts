// Proxy login bookkeeping (unit-tested).

/**
 * Remembers which requests we already gave the proxy login to. The browser asks once per
 * request; asking AGAIN for the same request means the proxy refused that login. Many
 * requests asking at the same time (a page opening several connections) is normal and
 * must not count as a failure.
 */
export class LoginChallenges {
  private seen = new Map<string, number>();
  constructor(private readonly keepMs = 60_000) {}

  /** Records a challenge. -> true when this request was already answered (login refused). */
  refused(requestId: string, now = Date.now()): boolean {
    for (const [id, t] of this.seen) if (now - t > this.keepMs) this.seen.delete(id);
    const again = this.seen.has(requestId);
    this.seen.set(requestId, now);
    return again;
  }

  clear(): void {
    this.seen.clear();
  }
}

/** Resolves with the promise's value, or with `fallback` after `ms`. */
export function within<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(fallback), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, () => { clearTimeout(t); resolve(fallback); });
  });
}
