import type { ProxyProfile } from "./types";

/** PAC directive for one proxy. */
export function pacTarget(p: Pick<ProxyProfile, "scheme" | "host" | "port">): string {
  const kind = p.scheme === "https" ? "HTTPS" : p.scheme === "socks5" ? "SOCKS5" : p.scheme === "socks4" ? "SOCKS" : "PROXY";
  return `${kind} ${p.host}:${p.port}`;
}

export const TEST_MARK = "rs_test=";

/**
 * PAC for a test run: a request whose URL carries `rs_test=<id>` goes through
 * that proxy only (no DIRECT fallback, so a dead proxy really fails). All other
 * traffic keeps using `fallback` (the active proxy, or DIRECT when off).
 * Chrome passes the full URL to PAC for http:// requests, which is why the
 * test URL is plain http. Hosts in `direct` (the OrbitHub server) always go
 * DIRECT so signing in and saving keep working during a test.
 */
export function buildTestPac(profiles: ProxyProfile[], fallback: string, direct: string[] = [], only: readonly string[] = []): string {
  const map: Record<string, string> = {};
  for (const p of profiles) map[p.id] = pacTarget(p);
  const directList = direct.map((h) => h.toLowerCase().replace(/^\*\./, ""));
  // "Only these sites" mode: other traffic uses the active proxy only for those sites.
  const onlyList = only.length ? [...only.map((h) => h.toLowerCase().replace(/^\*\./, "")), ...IP_CHECK_HOSTS] : [];
  return `var MAP = ${JSON.stringify(map)};
var FALLBACK = ${JSON.stringify(fallback)};
var DIRECT_HOSTS = ${JSON.stringify(directList)};
var ONLY = ${JSON.stringify(onlyList)};
function FindProxyForURL(url, host) {
  var i = url.indexOf(${JSON.stringify(TEST_MARK)});
  if (i >= 0) {
    var id = url.substring(i + ${TEST_MARK.length}).split("&")[0];
    if (Object.prototype.hasOwnProperty.call(MAP, id)) return MAP[id];
    return "DIRECT";
  }
  var h = String(host).toLowerCase();
  for (var d = 0; d < DIRECT_HOSTS.length; d++) {
    if (h === DIRECT_HOSTS[d] || dnsDomainIs(h, "." + DIRECT_HOSTS[d])) return "DIRECT";
  }
  if (isPlainHostName(host) || host === "localhost" || shExpMatch(host, "127.*") ||
      isInNet(host, "10.0.0.0", "255.0.0.0") || isInNet(host, "172.16.0.0", "255.240.0.0") ||
      isInNet(host, "192.168.0.0", "255.255.0.0")) {
    return "DIRECT";
  }
  if (ONLY.length) {
    for (var o = 0; o < ONLY.length; o++) {
      if (h === ONLY[o] || dnsDomainIs(h, "." + ONLY[o])) return FALLBACK;
    }
    return "DIRECT";
  }
  return FALLBACK;
}`;
}

/** Services the IP check uses: always through the proxy, also in "only these sites" mode. */
export const IP_CHECK_HOSTS: readonly string[] = ["api.ipify.org", "icanhazip.com", "checkip.amazonaws.com"];

/**
 * PAC for "only these sites use the proxy": a host in `only` (or a subdomain of one), and the
 * IP check services, go to `target`; everything else connects directly. Hosts in `direct`
 * (the server, sites that skip the proxy) are direct even when listed in `only`.
 */
export function buildOnlyPac(target: string, only: readonly string[], direct: readonly string[] = []): string {
  const clean = (l: readonly string[]) => l.map((h) => h.trim().toLowerCase().replace(/^\*\./, "")).filter(Boolean);
  return `var TARGET = ${JSON.stringify(target)};
var ONLY = ${JSON.stringify([...clean(only), ...IP_CHECK_HOSTS])};
var DIRECT_HOSTS = ${JSON.stringify(clean(direct))};
function inList(h, list) {
  for (var i = 0; i < list.length; i++) {
    if (h === list[i] || dnsDomainIs(h, "." + list[i])) return true;
  }
  return false;
}
function FindProxyForURL(url, host) {
  var h = String(host).toLowerCase();
  if (inList(h, DIRECT_HOSTS)) return "DIRECT";
  return inList(h, ONLY) ? TARGET : "DIRECT";
}`;
}

/** The test id carried in a URL, if any. */
export function testIdFromUrl(url: string): string | null {
  const i = url.indexOf(TEST_MARK);
  if (i < 0) return null;
  return url.substring(i + TEST_MARK.length).split("&")[0] || null;
}
