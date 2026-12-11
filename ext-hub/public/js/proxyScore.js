// Proxy score: same formula as RelaySwitch (relayswitch/src/core/score.ts) and the server
// (src/lib/score.js), so the panel and the extension show the same numbers.
// "Now" score about the current exit IP: its checks from the 24 h before the latest check,
// newer ones counting more; 70 points for how often it worked, 30 for speed, minus 15 if the
// latest check failed. `stale` = latest check over 24 h old; `week` = checks that worked in 7 days.
export const SCORE_WINDOW = 20; // checks shown as bars
const FAST_MS = 300;
const SLOW_MS = 3000;
const HOUR = 3600 * 1000;
const NOW_WINDOW_MS = 24 * HOUR;
const HALF_LIFE_MS = 6 * HOUR;
export const STALE_MS = 24 * HOUR;
export const WEEK_MS = 7 * 24 * HOUR;

function median(values) {
    const s = [...values].sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** The latest run of checks of the current exit IP (failures carry no IP and stay with the run they follow). */
function currentIpRun(all, lastIp) {
    if (!lastIp) return all.slice();
    let i = all.length - 1;
    while (i >= 0 && !(all[i].ok && all[i].ip && all[i].ip !== lastIp)) i--;
    const run = all.slice(i + 1);
    // Failures before the first check of this IP happened while the IP was changing.
    const first = run.findIndex((r) => r.ok && r.ip === lastIp);
    return first > 0 ? run.slice(first) : run;
}

/** results oldest -> newest ({ t, ok, ms, ip, error }); `now` = epoch ms. */
export function scoreOf(all = [], now = Date.now()) {
    const last = all[all.length - 1];
    let lastIp = null;
    for (let i = all.length - 1; i >= 0; i--) if (all[i].ok && all[i].ip) { lastIp = all[i].ip; break; }
    const weekRows = all.filter((r) => now - r.t <= WEEK_MS);
    const week = { ok: weekRows.filter((r) => r.ok).length, total: weekRows.length };
    if (!last) return { value: null, okCount: 0, samples: 0, reliability: null, medianMs: null, lastIp, lastChecked: null, lastOk: null, lastMs: null, lastError: null, stale: false, ipSince: null, week };
    const run = currentIpRun(all, lastIp).filter((r) => last.t - r.t <= NOW_WINDOW_MS);
    let wSum = 0;
    let wOk = 0;
    for (const r of run) {
        const w = Math.pow(0.5, (last.t - r.t) / HALF_LIFE_MS);
        wSum += w;
        if (r.ok) wOk += w;
    }
    const reliability = wSum ? wOk / wSum : 0;
    const okTimed = run.filter((r) => r.ok && typeof r.ms === "number");
    const medianMs = okTimed.length ? Math.round(median(okTimed.map((r) => r.ms))) : null;
    const speed = medianMs === null ? 0 : Math.min(1, Math.max(0, (SLOW_MS - medianMs) / (SLOW_MS - FAST_MS)));
    let value = reliability * 70 + speed * 30;
    if (!last.ok) value -= 15;
    value = Math.round(Math.min(100, Math.max(0, value)));
    return {
        value,
        okCount: run.filter((r) => r.ok).length,
        samples: run.length,
        reliability,
        medianMs,
        lastIp,
        lastChecked: last.t,
        lastOk: !!last.ok,
        lastMs: last.ok && typeof last.ms === "number" ? last.ms : null,
        lastError: last.ok ? null : last.error || null,
        stale: now - last.t > STALE_MS,
        ipSince: lastIp && run.length ? run[0].t : null,
        week
    };
}

export function scoreBand(value) {
    if (value === null || value === undefined) return "none";
    if (value >= 80) return "good";
    if (value >= 50) return "fair";
    return "poor";
}


/**
 * IP reputation record from the server (proxycheck.io, when switched on in Settings) -> a label.
 * tone: "ok" | "warn" | "bad". Flags: proxy, vpn, tor, compromised, scraper, hosting, anonymous.
 */
export function reputationLabel(rep) {
  if (!rep) return null;
  const flags = rep.flags || [];
  const risk = typeof rep.risk === "number" ? rep.risk : null;
  const tone = (risk !== null && risk >= 67) || flags.some((f) => ["proxy", "tor", "compromised", "scraper"].includes(f))
    ? "bad"
    : (risk !== null && risk >= 34) || flags.some((f) => ["vpn", "hosting", "anonymous"].includes(f)) ? "warn" : "ok";
  const names = { proxy: "Known proxy", vpn: "VPN", tor: "Tor", compromised: "Compromised", scraper: "Scraper", hosting: "Datacenter", anonymous: "Anonymous" };
  const parts = [risk !== null ? `Risk ${risk}` : "", ...flags.filter((f) => f !== "anonymous").map((f) => names[f] || f), rep.type && !flags.includes("hosting") ? rep.type : ""].filter(Boolean);
  const text = parts.join(" · ") || "No flags";
  const title = `IP reputation (proxycheck.io): ${text}${rep.provider ? " · " + rep.provider : ""}. Websites may block or challenge flagged IPs.`;
  return { text, tone, title };
}
