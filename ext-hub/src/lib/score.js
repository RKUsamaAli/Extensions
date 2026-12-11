'use strict';
/**
 * Proxy score - the same formula as RelaySwitch (relayswitch/src/core/score.ts) and the
 * panel (public/js/proxyScore.js), so every screen shows the same number.
 *
 * "Now" score, 0..100, about the exit IP the proxy uses now:
 * - only checks of the current exit IP (a rotating proxy keeps its name but gets new IPs;
 *   the old IP's failures don't count), from the 24 h before the latest check
 * - newer checks count more (a check 6 h older counts half)
 * - 70 points for how often it worked, 30 for speed (median of OK checks: 300 ms = full,
 *   3000 ms = none), minus 15 when the latest check failed
 * `stale` = the latest check is over 24 h old (the score is shown greyed out).
 * `week`  = checks that worked in the last 7 days, all IPs (how reliable the proxy is).
 */
const SCORE_WINDOW = 20; // checks shown as bars
const FAST_MS = 300;
const SLOW_MS = 3000;
const HOUR = 3600 * 1000;
const NOW_WINDOW_MS = 24 * HOUR;
const HALF_LIFE_MS = 6 * HOUR;
const STALE_MS = 24 * HOUR;
const WEEK_MS = 7 * 24 * HOUR;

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
function scoreOf(all = [], now = Date.now()) {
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
    const okTimed = run.filter((r) => r.ok && typeof r.ms === 'number');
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
        lastMs: last.ok && typeof last.ms === 'number' ? last.ms : null,
        lastError: last.ok ? null : last.error || null,
        stale: now - last.t > STALE_MS,
        ipSince: lastIp && run.length ? run[0].t : null,
        week
    };
}

function scoreBand(value) {
    if (value === null || value === undefined) return 'none';
    if (value >= 80) return 'good';
    if (value >= 50) return 'fair';
    return 'poor';
}

module.exports = { scoreOf, scoreBand, SCORE_WINDOW, STALE_MS, WEEK_MS };
