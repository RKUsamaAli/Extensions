import { IP_CHECK_TIMEOUT_MS } from "../shared/config";
import { IP_CHECK_URLS, parseIp } from "../core/health";

/** The proxy answered 407 (it wants a login, or refused the one it got). */
export class LoginRefused extends Error {
  constructor() {
    super("The proxy refused the login (407)");
  }
}

export interface IpResult {
  ip: string;
  latencyMs: number;
}

async function tryOne(url: string): Promise<IpResult> {
  const started = performance.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), IP_CHECK_TIMEOUT_MS);
  try {
    const res = await fetch(url, { cache: "no-store", signal: ctrl.signal });
    if (res.status === 407) throw new LoginRefused();
    if (!res.ok) throw new Error(`IP check HTTP ${res.status}`);
    const ip = parseIp(await res.text());
    if (!ip) throw new Error("IP check returned no IP");
    return { ip, latencyMs: Math.round(performance.now() - started) };
  } catch (err) {
    if (ctrl.signal.aborted) throw new Error("IP check timed out");
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Extension fetches go through the browser's proxy, so this is the exit IP.
 * One IP service being slow or blocked (ad blockers, some providers, mobile
 * networks) must not look like a broken proxy, so several are tried in turn.
 */
export async function checkExitIp(): Promise<IpResult> {
  let last: unknown = null;
  for (const url of IP_CHECK_URLS) {
    try {
      return await tryOne(url);
    } catch (err) {
      last = err;
      // A 407 is about the proxy, not the IP service: the next service would get it too.
      if (err instanceof LoginRefused) break;
    }
  }
  throw last instanceof Error ? last : new Error("IP check failed");
}
