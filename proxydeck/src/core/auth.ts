// Proxy login bookkeeping (unit-tested).

/**
 * Remembers which requests we already gave the proxy login to. The browser asks once per
 * request; asking AGAIN for the same request means the proxy refused that login. Many
 * requests asking at the same time (a page opening several connections) is normal and
 * must not count as a failure.
 */
export class LoginChallenges {
  private seen = new Map<string, number>();
  private tries = new Map<string, number>();
  constructor(private readonly keepMs = 60_000) {}

  /** Records a challenge. -> true when this request was already answered (login refused). */
  refused(requestId: string, now = Date.now()): boolean {
    for (const [id, t] of this.seen) {
      if (now - t > this.keepMs) {
        this.seen.delete(id);
        this.tries.delete(id);
      }
    }
    const again = this.seen.has(requestId);
    this.seen.set(requestId, now);
    return again;
  }

  /** Records a challenge. -> how often this request asked so far (1 = first time). */
  attempt(requestId: string, now = Date.now()): number {
    for (const [id, t] of this.seen) {
      if (now - t > this.keepMs) {
        this.seen.delete(id);
        this.tries.delete(id);
      }
    }
    const n = (this.tries.get(requestId) ?? 0) + 1;
    this.seen.set(requestId, now);
    this.tries.set(requestId, n);
    return n;
  }

  clear(): void {
    this.tries.clear();
    this.seen.clear();
  }
}

/**
 * How often one request gets the login. A proxy can refuse a right login for a moment
 * (too many connections, its login service busy), so the same request gets it once more;
 * after that only this request fails (no endless loop), the next one starts fresh. A
 * refused login never turns the proxy off: that went direct (real IP) and stayed off
 * after the proxy was fine again.
 */
export const LOGIN_TRIES_PER_REQUEST = 2;

/** After this long of refused logins (no page or check getting through), say it may be a wrong login. */
export const WRONG_LOGIN_AFTER_MS = 2 * 60_000;

/** Status text while the proxy refuses the login. */
export function refusedStatus(troubleSince: number, now: number, serverRefusedToo: boolean): string {
  if (now - troubleSince >= WRONG_LOGIN_AFTER_MS && serverRefusedToo) {
    return "The proxy refuses the login (wrong username or password?) · retrying every minute";
  }
  return "The proxy refused the login · retrying";
}

/** Resolves with the promise's value, or with `fallback` after `ms`. */
export function within<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(fallback), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, () => { clearTimeout(t); resolve(fallback); });
  });
}
