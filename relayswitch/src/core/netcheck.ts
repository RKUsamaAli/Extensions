// Telling "the proxy is broken" apart from "this device has no internet" (unit-tested).

/** A request that never reached an answer (no HTTP status): offline, network change, refused tunnel. */
export function isConnectionError(text: string): boolean {
  return /Failed to fetch|NetworkError|Load failed|ERR_[A-Z_]+|network changed/i.test(text);
}

/**
 * True when this device can reach the internet without the proxy. The server's address
 * always skips the proxy, so if it doesn't answer either, the device is offline (just woke
 * from sleep, Wi-Fi switching, no signal) and a failed check says nothing about the proxy.
 */
export async function deviceOnline(
  apiBase: string,
  { onLine = true, fetchFn = fetch, timeoutMs = 5_000 }: { onLine?: boolean; fetchFn?: typeof fetch; timeoutMs?: number } = {},
): Promise<boolean> {
  if (!onLine) return false;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchFn(`${apiBase.replace(/\/+$/, "")}/healthz`, { cache: "no-store", signal: ctrl.signal });
    return res.status > 0;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** Short text for a check that failed. */
export function checkErrorText(text: string): string {
  return isConnectionError(text) ? "Couldn't connect through the proxy" : text;
}
