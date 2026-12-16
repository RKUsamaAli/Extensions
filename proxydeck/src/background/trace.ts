// Login trace lines in the log (event "trace"): every proxy login challenge with what was
// answered, every 407 or proxy error the browser got, and every IP check request.
import { ChallengeCounter, describeChallenge, describeRequest, TraceLimiter, type AuthAnswer, type ChallengeInfo, type RequestInfo } from "../core/trace";
import type { ProxyProfile } from "../core/types";
import { activeProfile, log, who } from "../shared/storage";

const limiter = new TraceLimiter();
export const challengeCount = new ChallengeCounter();

export async function trace(detail: string, profile?: ProxyProfile | null): Promise<void> {
  const dropped = limiter.take();
  if (dropped === null) return;
  const p = profile === undefined ? await activeProfile() : profile;
  const note = dropped ? ` (${dropped} trace lines skipped before this)` : "";
  await log({ level: "info", event: "trace", ...who(p), detail: `${detail}${note}` });
}

export function traceChallenge(d: ChallengeInfo, answer: AuthAnswer): void {
  const n = challengeCount.add(d.requestId);
  void trace(describeChallenge(d, n, answer)).catch(() => {});
}

interface DoneInfo extends RequestInfo {
  statusCode?: number;
  statusLine?: string;
  ip?: string;
  fromCache?: boolean;
  error?: string;
}

const PROXY_ERROR = /PROXY|TUNNEL|SOCKS/;

/** A request ended with 407 or a proxy error: log it with how often it asked for the login. */
export function traceDone(d: DoneInfo): void {
  const is407 = d.statusCode === 407;
  const proxyErr = !!d.error && PROXY_ERROR.test(d.error);
  if (!is407 && !proxyErr) return;
  const asked = challengeCount.count(d.requestId);
  const what = is407 ? `got ${d.statusLine || "407"}` : `failed ${d.error}`;
  const via = d.ip ? ` · via ${d.ip}` : "";
  const note = is407 && asked === 0 ? " · the browser never asked the extension for the login" : ` · login asked ${asked}x`;
  void trace(`${what} · ${describeRequest(d)}${via}${note}`).catch(() => {});
}
