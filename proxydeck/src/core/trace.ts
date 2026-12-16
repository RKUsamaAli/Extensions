// Login trace: short log lines that show which request asked for the proxy login, what the
// extension answered and what came back. Used to debug 407s (unit-tested).

/**
 * 4 hex characters of FNV-1a of the password. Shows whether the browser and the server use
 * the same password without logging it (65 536 values: says nothing useful about it).
 * The servers compute the same tag (lib/proxyCheck.js passwordTag).
 */
export function passwordTag(password: string): string {
  let h = 0x811c9dc5;
  for (const ch of new TextEncoder().encode(password)) {
    h ^= ch;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return ((h ^ (h >>> 16)) & 0xffff).toString(16).padStart(4, "0");
}

/** host + path, no query (it can hold tokens), at most 80 characters. */
export function shortUrl(url: string): string {
  try {
    const u = new URL(url);
    const s = `${u.protocol === "https:" ? "" : `${u.protocol}//`}${u.host}${u.pathname}`;
    return s.length > 80 ? `${s.slice(0, 77)}...` : s;
  } catch {
    return url.slice(0, 80);
  }
}

/** Who started the request: this extension (IP check, test), a site, or the browser. */
export function originOf(initiator: string | undefined, tabId: number): string {
  if (initiator?.startsWith("chrome-extension://") || initiator?.startsWith("moz-extension://")) return "extension";
  if (initiator) {
    try {
      return `site ${new URL(initiator).host}`;
    } catch {
      return `site ${initiator}`;
    }
  }
  return tabId >= 0 ? `tab ${tabId}` : "browser";
}

export interface RequestInfo {
  requestId: string;
  method?: string;
  url: string;
  type?: string;
  initiator?: string;
  tabId: number;
}

export function describeRequest(d: RequestInfo): string {
  return `req ${d.requestId} · ${d.method ?? "GET"} ${shortUrl(d.url)} · ${d.type ?? "other"} · from ${originOf(d.initiator, d.tabId)}`;
}

export interface ChallengeInfo extends RequestInfo {
  isProxy: boolean;
  scheme?: string;
  realm?: string;
  challenger: { host: string; port: number };
}

export type AuthAnswer =
  | { cancel?: boolean; authCredentials?: { username: string; password: string } }
  | undefined;

/** One login challenge and what the extension answered. `n` = how often this request asked. */
export function describeChallenge(d: ChallengeInfo, n: number, answer: AuthAnswer): string {
  const who = `${d.isProxy ? "proxy" : "website"} ${d.challenger.host}:${d.challenger.port}`;
  const how = [d.scheme || "?", d.realm ? `realm "${d.realm.slice(0, 40)}"` : ""].filter(Boolean).join(" ");
  let ans: string;
  if (answer?.authCredentials) {
    const { username, password } = answer.authCredentials;
    ans = `sent user ${username}, password ${password.length} chars #${passwordTag(password)}`;
  } else if (answer?.cancel) {
    ans = "cancelled (no login sent)";
  } else {
    ans = "not answered";
  }
  return `login asked #${n} by ${who} (${how}) · ${describeRequest(d)} · ${ans}`;
}

/** At most `max` lines per `windowMs`, so a page with hundreds of requests can't flood the log. */
export class TraceLimiter {
  private times: number[] = [];
  private dropped = 0;
  constructor(private readonly max = 40, private readonly windowMs = 10 * 60_000) {}

  /** -> null: drop it; otherwise how many were dropped before this one (to report). */
  take(now = Date.now()): number | null {
    this.times = this.times.filter((t) => now - t < this.windowMs);
    if (this.times.length >= this.max) {
      this.dropped++;
      return null;
    }
    this.times.push(now);
    const d = this.dropped;
    this.dropped = 0;
    return d;
  }
}

/** Counts challenges per request (the browser asks again when the login was refused). */
export class ChallengeCounter {
  private seen = new Map<string, { n: number; t: number }>();
  constructor(private readonly keepMs = 5 * 60_000) {}

  add(requestId: string, now = Date.now()): number {
    for (const [id, v] of this.seen) if (now - v.t > this.keepMs) this.seen.delete(id);
    const n = (this.seen.get(requestId)?.n ?? 0) + 1;
    this.seen.set(requestId, { n, t: now });
    return n;
  }

  count(requestId: string): number {
    return this.seen.get(requestId)?.n ?? 0;
  }
}
