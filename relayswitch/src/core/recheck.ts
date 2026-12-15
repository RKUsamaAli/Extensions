// After the browser still gets 407 (login refused) from a proxy, the server checks the same
// proxy with the same username. That tells a wrong login apart from a browser problem
// (Chrome answering with an old login, a stale connection, another username on the
// same gateway).

/** What the server's check answered (POST /relayswitch/proxies/:id/recheck). */
export interface RecheckResult {
  ok: boolean;
  ms?: number | null;
  ip?: string | null;
  error?: string | null;
  username: string;
  cached?: boolean;
}

/**
 * "browser": the server got in with the same login, so the proxy and login are fine and the
 * browser's failure is not counted.
 * "proxy": the server failed too, so it is a real failure.
 * "unknown": the server couldn't be asked (offline, signed out, slow).
 */
export type RecheckVerdict = "browser" | "proxy" | "unknown";

export function recheckVerdict(r: RecheckResult | null | undefined): RecheckVerdict {
  if (!r || typeof r.ok !== "boolean") return "unknown";
  return r.ok ? "browser" : "proxy";
}

/** Failure text when the server's check failed as well. */
export function refusedText(r: RecheckResult): string {
  const err = r.error || "failed";
  return /407|login/i.test(err)
    ? "The proxy refused the login (407) · the server got the same answer"
    : `The proxy refused the login (407) · the server's check failed too: ${err}`;
}

/** Log text when only the browser was refused. */
export function browserOnlyText(r: RecheckResult): string {
  const where = [r.ip, typeof r.ms === "number" ? `${r.ms} ms` : ""].filter(Boolean).join(", ");
  return `browser got 407 as ${r.username}; the server's check with the same login worked${where ? ` (${where})` : ""}, so it isn't counted`;
}

/** How long a "browser only" answer lets the extension retry before it gives up. */
export const BROWSER_ONLY_RETRY_MS = 10 * 60_000;

export type AuthFailAction =
  /** Server got in: forget the login, start again, don't turn off. */
  | "retry"
  /** Server got in, but we already retried a moment ago: turn off, it's this browser. */
  | "off_browser"
  /** Server refused too, or couldn't be asked: turn off as a wrong login. */
  | "off_login";

/** What to do after the browser was refused MAX_AUTH_FAILURES times in a row. */
export function authFailAction(verdict: RecheckVerdict, lastBrowserOnlyAt: number | null, now: number): AuthFailAction {
  if (verdict !== "browser") return "off_login";
  if (lastBrowserOnlyAt !== null && now - lastBrowserOnlyAt < BROWSER_ONLY_RETRY_MS) return "off_browser";
  return "retry";
}
