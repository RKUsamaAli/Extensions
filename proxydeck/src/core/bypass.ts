// Sites that never go through the proxy (unit-tested).
//
// "example.com" means the site and all its subdomains. The admin keeps a list in OrbitHub
// (sites that fail through the proxy or don't need it); the browser's own background
// services are always skipped: they are not pages the user opens, they only cost
// bandwidth and show up as failed requests on the proxy account.

export const BROWSER_BYPASS: readonly string[] = [
  "update.googleapis.com",
  "safebrowsing.googleapis.com",
  "safebrowsing.google.com",
  "optimizationguide-pa.googleapis.com",
  "content-autofill.googleapis.com",
  "clients1.google.com",
  "clients2.google.com",
  "clients2.googleusercontent.com",
  "edgedl.me.gvt1.com",
  "redirector.gvt1.com",
  "mtalk.google.com",
];

/** Chrome bypassList entries for host names: the host itself and its subdomains. */
export function bypassRules(hosts: readonly string[]): string[] {
  const out = new Set<string>();
  for (const raw of hosts) {
    const h = raw.trim().toLowerCase().replace(/^\*\./, "");
    if (!h) continue;
    out.add(h);
    if (h.includes(".") && !/^[\d.]+$/.test(h)) out.add(`*.${h}`);
  }
  return [...out];
}

/** True when `host` is one of `hosts` or a subdomain of one. */
export function hostIn(host: string, hosts: readonly string[]): boolean {
  const h = host.toLowerCase();
  return hosts.some((x) => {
    const d = x.toLowerCase().replace(/^\*\./, "");
    return h === d || h.endsWith("." + d);
  });
}
