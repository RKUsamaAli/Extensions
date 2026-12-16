import { IP_CHECK_TIMEOUT_MS } from "../shared/config";
import { IP_CHECK_URLS, IP_CHECK_URLS_TLS, parseIp } from "../core/health";
import { firstOk } from "../core/race";
import { shortUrl } from "../core/trace";
import { trace } from "./trace";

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

async function tryOne(url: string, stop: AbortSignal): Promise<IpResult> {
  const started = performance.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), IP_CHECK_TIMEOUT_MS);
  // Another service answered first: stop this one quietly.
  stop.addEventListener("abort", () => ctrl.abort(), { once: true });
  try {
    const res = await fetch(url, { cache: "no-store", signal: ctrl.signal });
    const ms = Math.round(performance.now() - started);
    const auth = res.headers.get("proxy-authenticate");
    void trace(`IP check GET ${shortUrl(url)} → ${res.status} in ${ms} ms${auth ? ` · Proxy-Authenticate: ${auth.slice(0, 60)}` : ""}`).catch(() => {});
    if (res.status === 407) throw new LoginRefused();
    if (!res.ok) throw new Error(`IP check HTTP ${res.status}`);
    const ip = parseIp(await res.text());
    if (!ip) throw new Error("IP check returned no IP");
    return { ip, latencyMs: Math.round(performance.now() - started) };
  } catch (err) {
    if (!stop.aborted && !(err instanceof LoginRefused) && !(err instanceof Error && err.message.startsWith("IP check"))) {
      void trace(`IP check GET ${shortUrl(url)} → ${ctrl.signal.aborted ? "timed out" : err instanceof Error ? err.message : String(err)}`).catch(() => {});
    }
    if (ctrl.signal.aborted) throw new Error("IP check timed out");
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Extension fetches go through the browser's proxy, so this is the exit IP.
 * One IP service being slow or blocked (ad blockers, some providers, mobile
 * networks) must not look like a broken proxy, so all are asked at once and the
 * first answer wins (asking them in turn waited up to 7 s for a blocked one).
 */
export async function checkExitIp(): Promise<IpResult> {
  const race = (urls: readonly string[]) =>
    firstOk(urls.map((url) => (stop: AbortSignal) => tryOne(url, stop)), (err) => err instanceof LoginRefused);
  try {
    return await race(IP_CHECK_URLS);
  } catch (err) {
    // A 407 is about the proxy, not the IP service: HTTPS would get it too.
    if (err instanceof LoginRefused) throw err;
    return race(IP_CHECK_URLS_TLS);
  }
}
