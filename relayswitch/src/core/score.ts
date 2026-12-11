import type { CheckResult } from "./types";

/** How many recent results are shown as bars. */
export const SCORE_WINDOW = 20;
/** At or under this response time a proxy gets full speed points. */
export const FAST_MS = 300;
/** At or over this response time it gets none. */
export const SLOW_MS = 3000;
const HOUR = 3_600_000;
/** The "now" score looks at the current IP's checks from this long before the latest check. */
export const NOW_WINDOW_MS = 24 * HOUR;
/** A check this much older than the latest one counts half. */
export const HALF_LIFE_MS = 6 * HOUR;
/** The score is shown as "not checked recently" when the latest check is older than this. */
export const STALE_MS = 24 * HOUR;
export const WEEK_MS = 7 * 24 * HOUR;

export interface Score {
  /** 0..100 about the current exit IP, or null when the proxy has never been checked. */
  value: number | null;
  /** Weighted share of the current IP's recent checks that worked, 0..1. */
  reliability: number | null;
  /** Median response time of the current IP's recent successful checks. */
  medianMs: number | null;
  /** Checks behind the score (current IP, last 24 h). */
  samples: number;
  okCount: number;
  lastIp: string | null;
  lastChecked: number | null;
  lastOk: boolean | null;
  /** Response time of the latest check, if it worked: how the proxy does right now. */
  lastMs: number | null;
  /** The latest check is over 24 h old: show the score greyed out. */
  stale: boolean;
  /** First check of the current exit IP in the score. */
  ipSince: number | null;
  /** Checks that worked in the last 7 days, all IPs. */
  week: { ok: number; total: number };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** The latest run of checks of the current exit IP (failures carry no IP and stay with the run they follow). */
function currentIpRun(all: CheckResult[], lastIp: string | null): CheckResult[] {
  if (!lastIp) return all.slice();
  let i = all.length - 1;
  while (i >= 0 && !(all[i]!.ok && all[i]!.ip && all[i]!.ip !== lastIp)) i--;
  const run = all.slice(i + 1);
  // Failures before the first check of this IP happened while the IP was changing.
  const first = run.findIndex((r) => r.ok && r.ip === lastIp);
  return first > 0 ? run.slice(first) : run;
}

/**
 * "Now" score, 0..100, about the exit IP the proxy uses now (same formula as the server):
 * - only checks of the current exit IP (a rotating proxy keeps its name but gets new IPs;
 *   the old IP's failures don't count), from the 24 h before the latest check
 * - newer checks count more (a check 6 h older counts half)
 * - 70 points for how often it worked, 30 for speed (median: FAST_MS = full, SLOW_MS = none),
 *   minus 15 if the latest check failed
 */
export function scoreOf(all: CheckResult[], now = Date.now()): Score {
  const last = all[all.length - 1];
  const lastIp = [...all].reverse().find((r) => r.ok && r.ip)?.ip ?? null;
  const weekRows = all.filter((r) => now - r.t <= WEEK_MS);
  const week = { ok: weekRows.filter((r) => r.ok).length, total: weekRows.length };
  if (!last) {
    return { value: null, reliability: null, medianMs: null, samples: 0, okCount: 0, lastIp, lastChecked: null, lastOk: null, lastMs: null, stale: false, ipSince: null, week };
  }
  const run = currentIpRun(all, lastIp).filter((r) => last.t - r.t <= NOW_WINDOW_MS);
  let wSum = 0;
  let wOk = 0;
  for (const r of run) {
    const w = Math.pow(0.5, (last.t - r.t) / HALF_LIFE_MS);
    wSum += w;
    if (r.ok) wOk += w;
  }
  const reliability = wSum ? wOk / wSum : 0;
  const ok = run.filter((r) => r.ok && typeof r.ms === "number");
  const medianMs = ok.length ? Math.round(median(ok.map((r) => r.ms!))) : null;
  const speed = medianMs === null ? 0 : Math.min(1, Math.max(0, (SLOW_MS - medianMs) / (SLOW_MS - FAST_MS)));
  let value = reliability * 70 + speed * 30;
  if (!last.ok) value -= 15;
  value = Math.round(Math.min(100, Math.max(0, value)));
  return {
    value,
    reliability,
    medianMs,
    samples: run.length,
    okCount: run.filter((r) => r.ok).length,
    lastIp,
    lastChecked: last.t,
    lastOk: last.ok,
    lastMs: last.ok && typeof last.ms === "number" ? last.ms : null,
    stale: now - last.t > STALE_MS,
    ipSince: lastIp && run.length ? run[0]!.t : null,
    week,
  };
}

export type ScoreBand = "good" | "fair" | "poor" | "none";

export function scoreBand(value: number | null): ScoreBand {
  if (value === null) return "none";
  if (value >= 80) return "good";
  if (value >= 50) return "fair";
  return "poor";
}

/** Sorts best score first; never-checked proxies last; ties by name. */
export function byBestScore<T extends { id: string }>(scores: Record<string, number | null | undefined>, name: (p: T) => string) {
  return (a: T, b: T): number => {
    const x = scores[a.id] ?? null;
    const y = scores[b.id] ?? null;
    if (x !== y) {
      if (x === null) return 1;
      if (y === null) return -1;
      return y - x;
    }
    return name(a).localeCompare(name(b), undefined, { numeric: true, sensitivity: "base" });
  };
}
