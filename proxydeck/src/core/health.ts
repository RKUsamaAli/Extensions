import { hostIn } from "./bypass";
// Pure helpers that decide whether the proxy is really working (unit-tested).

/** Services that return the caller's IP, asked all at once (first answer wins). Plain HTTP:
 * through a proxy, HTTPS adds a TLS handshake (about 2 round trips) and the answer is only
 * this browser's public IP. */
export const IP_CHECK_URLS = [
  "http://api.ipify.org/?format=json",
  "http://icanhazip.com/",
  "http://checkip.amazonaws.com/",
] as const;

/** Tried only when every HTTP service failed (a network that blocks plain HTTP). */
export const IP_CHECK_URLS_TLS = [
  "https://api.ipify.org?format=json",
  "https://icanhazip.com/",
  "https://checkip.amazonaws.com/",
] as const;

const IPV4 = /^(\d{1,3})(\.\d{1,3}){3}$/;
const IPV6 = /^[0-9a-f:]+$/i;

/** {"ip":"1.2.3.4"} or a plain "1.2.3.4\n" -> "1.2.3.4"; null when no IP is found. */
export function parseIp(text: string): string | null {
  let t = String(text ?? "").trim();
  if (t.startsWith("{")) {
    try {
      const ip = (JSON.parse(t) as { ip?: unknown }).ip;
      t = typeof ip === "string" ? ip.trim() : "";
    } catch {
      return null;
    }
  }
  if (IPV4.test(t) && t.split(".").every((n) => Number(n) <= 255)) return t;
  if (t.includes(":") && IPV6.test(t) && t.length <= 39) return t;
  return null;
}

/**
 * True when a page at `url` does NOT go through the proxy: local and private
 * addresses (the bypass list) and the hosts in `direct` (the OrbitHub server).
 * Pages that load from anywhere else prove the proxy works.
 */
export function isDirectUrl(url: string, direct: readonly string[] = [], only: readonly string[] = []): boolean {
  let host: string;
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return true;
    host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  } catch {
    return true;
  }
  if (hostIn(host, direct)) return true;
  // "Only these sites" mode: any other site connects directly.
  if (only.length && !hostIn(host, only)) return true;
  if (host === "localhost" || host.endsWith(".localhost") || host === "::1" || !host.includes(".") && !host.includes(":")) return true;
  const m = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(host);
  if (m) {
    const a = Number(m[1]), b = Number(m[2]);
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  return false;
}

/** How long a page load counts as proof that the proxy works. */
export const RECENT_OK_MS = 120_000;
/** A page error within this time of a page that loaded is one bad site, not a broken proxy. */
export const SITE_ERROR_GRACE_MS = 20_000;

export const recentlyOk = (lastOkAt: number | null | undefined, now: number, within: number = RECENT_OK_MS): boolean =>
  typeof lastOkAt === "number" && now - lastOkAt >= 0 && now - lastOkAt <= within;
