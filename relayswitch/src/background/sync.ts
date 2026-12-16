// Everything the worker does with the ext-hub server: sign-in, loading the
// user's proxies/scores/logs into session storage, saving changes, sending
// logs and checks in batches, and the one-time upload of old local data.
import type { IpReputation } from "../core/reputation";
import type { RecheckResult } from "../core/recheck";
import { within } from "../core/auth";
import {
  chunk,
  checksToStats,
  normalizeApiBase,
  profileBody,
  remapIds,
  remapLogs,
  statsToChecks,
  toProfile,
  type ServerProxy,
} from "../core/hubdata";
import type { CheckResult, LogEntry, ProxyProfile, ProxyStats } from "../core/types";
import { scoreOf } from "../core/score";
import { FLUSH_MS, LOG_LIMIT, MAX_BATCH, MAX_BULK, STALE_MS } from "../shared/config";
import { Hub, HubError, type Bootstrap, type HubStore } from "../shared/hub";
import type { AuthInfo, LegacyInfo } from "../shared/messages";
import {
  clearServerData,
  deviceId,
  getLegacy,
  getLocal,
  getSession,
  getSessionKeys,
  onQueued,
  removeLegacy,
  requeue,
  serial,
  setLocal,
  setSession,
  takePending,
} from "../shared/storage";

const store: HubStore = {
  async load() {
    const local = await getLocal();
    const session = await getSession();
    return {
      apiBase: local.apiBase,
      deviceId: local.deviceId || (await deviceId()),
      refreshToken: local.refreshToken,
      accessToken: session.accessToken,
      accessExpiresAt: session.accessExpiresAt,
    };
  },
  async save(patch) {
    const local: Parameters<typeof setLocal>[0] = {};
    const session: Parameters<typeof setSession>[0] = {};
    if ("apiBase" in patch) local.apiBase = patch.apiBase!;
    if ("deviceId" in patch) local.deviceId = patch.deviceId!;
    if ("refreshToken" in patch) local.refreshToken = patch.refreshToken ?? null;
    if ("accessToken" in patch) session.accessToken = patch.accessToken ?? null;
    if ("accessExpiresAt" in patch) session.accessExpiresAt = patch.accessExpiresAt ?? null;
    if (Object.keys(local).length) await setLocal(local);
    if (Object.keys(session).length) await setSession(session);
  },
};

/** Runs when the server ends the sign-in: the worker turns the proxy off. */
let signedOutHandler: (reason: string) => Promise<void> = async () => {};
export function onSignedOut(fn: (reason: string) => Promise<void>): void {
  signedOutHandler = fn;
}

export const hub = new Hub({
  store,
  version: chrome.runtime.getManifest().version,
  onSignedOut: (err) => signOutLocal(err.message),
});

/** Clears tokens and every bit of server data, turns the proxy off, remembers why. */
export async function signOutLocal(reason: string | null): Promise<void> {
  await hub.clearTokens();
  await signedOutHandler(reason ?? "");
  await clearServerData();
  await setLocal({ activeProfileId: null });
  await setSession({ authError: reason });
}

export async function authInfo(): Promise<AuthInfo> {
  const { refreshToken, apiBase } = await getLocal();
  const { auth, authError } = await getSession();
  if (!refreshToken) return { signedIn: false, apiBase, error: authError ?? undefined };
  return {
    signedIn: true,
    apiBase,
    user: auth?.user,
    entitlement: auth?.entitlement ?? null,
    error: authError ?? undefined,
  };
}

export async function isSignedIn(): Promise<boolean> {
  return !!(await getLocal()).refreshToken;
}

export async function requireSignedIn(): Promise<void> {
  if (!(await isSignedIn())) throw new Error("Sign in to RelaySwitch first.");
}

/** Checks access and version with the server and caches the user. */
export async function bootstrap(): Promise<Bootstrap> {
  const b = await hub.get<Bootstrap>("/bootstrap?ext=relayswitch");
  await setSession({
    auth: { signedIn: true, apiBase: (await getLocal()).apiBase, user: b.user, entitlement: b.entitlement },
    authError: b.enabled === false ? "RelaySwitch is switched off by the admin right now." : null,
    bypass: Array.isArray(b.proxyBypass) ? b.proxyBypass.filter((x) => typeof x === "string") : [],
    proxyOnly: b.proxyMode === "only" && Array.isArray(b.proxyOnly) ? b.proxyOnly.filter((x) => typeof x === "string") : [],
    loginTrace: b.loginTrace === true,
    bootstrapAt: Date.now(),
  });
  if (b.enabled === false) throw new HubError("ext_disabled", "RelaySwitch is switched off by the admin right now.", 503);
  return b;
}

export async function login(username: string, password: string, apiBase: string): Promise<void> {
  if (!username.trim() || !password) throw new Error("Enter your username and password.");
  await setSession({ authError: null });
  // A different account may sign in: never show the previous user's data.
  await clearServerData();
  await hub.login(username.trim(), password, normalizeApiBase(apiBase));
  await bootstrap();
  await loadAll(true);
}

export async function logout(): Promise<void> {
  await flush().catch(() => {});
  await hub.logout();
  await signOutLocal(null);
}

// ---- loading ----

let loading: Promise<void> | null = null;
let loadingFull = false;
/** Checks were sent since the last load: the scores on the server changed. */
let scoresChanged = false;

type ProxyList = { items?: ServerProxy[]; scores?: Record<string, { v: number | null; s?: boolean }>; version?: string; unchanged?: boolean };

/** Scores from a check history (only for a server that doesn't send them). */
function scoresFrom(stats: Record<string, ProxyStats>): Record<string, { v: number | null; s?: boolean }> {
  const now = Date.now();
  return Object.fromEntries(
    Object.entries(stats).map(([id, st]) => {
      const sc = scoreOf(st.results ?? [], now);
      return [id, sc.stale ? { v: sc.value, s: true } : { v: sc.value }];
    }),
  );
}
/** When the check history and logs were last loaded (they are only needed on screen). */
let extrasLoadedAt = 0;

/**
 * Loads the proxies from the server into session storage, and the check history and logs
 * unless `light`. The background refresh every minute is light: reloading up to 2000 log
 * lines and every check each minute cost network, CPU and big storage writes for nothing
 * when no extension page is open. The popup and options page load everything.
 */
export function loadAll(force = false, light = false): Promise<void> {
  if (loading) {
    // A light load is running and the full one is wanted: run it afterwards.
    return light || loadingFull ? loading : loading.then(() => loadAll(force, false));
  }
  loadingFull = !light;
  loading = (async () => {
    if (!(await isSignedIn())) return;
    const { loadedAt, listVersion } = await getSession();
    const now = Date.now();
    const needProxies = force || scoresChanged || !loadedAt || now - loadedAt >= STALE_MS;
    const needExtras = !light && (force || now - extrasLoadedAt >= STALE_MS);
    if (!needProxies && !needExtras) return;
    // Send what is waiting first so the reloaded lists include it.
    await flush().catch(() => {});
    scoresChanged = false;
    const [proxies, checks, logs] = await Promise.all([
      hub.get<ProxyList>(`/relayswitch/proxies?scores=1${listVersion && !force ? `&v=${encodeURIComponent(listVersion)}` : ""}`),
      needExtras ? hub.get<{ stats: Record<string, { results: CheckResult[] }>; ipInfo?: Record<string, IpReputation> }>("/relayswitch/checks") : null,
      needExtras ? hub.get<{ items: LogEntry[] }>(`/relayswitch/logs?limit=${LOG_LIMIT}`) : null,
    ]);
    if (proxies.unchanged && !checks) {
      await setSession({ loadedAt: Date.now() });
      return;
    }
    const list = proxies.unchanged ? (await getSessionKeys(["profiles"])).profiles : (proxies.items ?? []).map(toProfile);
    const { activeProfileId } = await getLocal();
    // The selected proxy must still exist on the server.
    if (activeProfileId && !list.some((p) => p.id === activeProfileId)) {
      await setLocal({ activeProfileId: list[0]?.id ?? null });
    }
    await serial(async () => {
      const s = await getSessionKeys(["pendingLogs", "profiles", "scores"]);
      const patch: Parameters<typeof setSession>[0] = { loadedAt: Date.now(), listVersion: typeof proxies.version === "string" ? proxies.version : null };
      // Unchanged proxies aren't written again.
      if (JSON.stringify(s.profiles) !== JSON.stringify(list)) patch.profiles = list;
      const scores = proxies.unchanged ? null : proxies.scores && typeof proxies.scores === "object" ? proxies.scores : checks ? scoresFrom(checksToStats(checks.stats)) : null;
      if (scores && JSON.stringify(scores) !== JSON.stringify(s.scores)) patch.scores = scores;
      if (checks && logs) {
        patch.stats = checksToStats(checks.stats);
        patch.ipInfo = checks.ipInfo && typeof checks.ipInfo === "object" ? checks.ipInfo : {};
        // Keep entries recorded locally that are still on their way.
        patch.logs = [...(logs.items ?? []), ...s.pendingLogs].slice(-LOG_LIMIT);
        extrasLoadedAt = Date.now();
      }
      await setSession(patch);
    });
  })().finally(() => {
    loading = null;
  });
  return loading;
}

// ---- proxies ----

/** Asks the server to check a proxy with the exact username the browser was refused with.
 * null when the server can't be asked (signed out, offline, no answer in 25 s). */
export async function recheckLogin(proxyId: string, username: string): Promise<RecheckResult | null> {
  if (!username) return null;
  try {
    if (!(await isSignedIn())) return null;
    const call = hub.post<RecheckResult>(`/relayswitch/proxies/${encodeURIComponent(proxyId)}/recheck`, { username });
    return await within(call.catch(() => null), 25_000, null);
  } catch {
    return null;
  }
}

// Proxies are added, edited and deleted only in the web panel (the server refuses these
// changes from the extension). The extension reads them and sends checks and logs.

export async function clearLogsRemote(): Promise<void> {
  await hub.del("/relayswitch/logs");
  await serial(() => setSession({ logs: [], pendingLogs: [] }));
}

// ---- sending logs and checks ----

let timer: ReturnType<typeof setTimeout> | undefined;
let flushing: Promise<void> | null = null;

export function scheduleFlush(ms = FLUSH_MS): void {
  if (timer !== undefined) return;
  timer = setTimeout(() => {
    timer = undefined;
    void flush().catch(() => {});
  }, ms);
}
onQueued(() => scheduleFlush());

/** Sends waiting logs and checks. On failure they are put back for the next try. */
export function flush(): Promise<void> {
  if (!flushing) {
    flushing = (async () => {
      if (!(await isSignedIn())) return;
      const { checks, logs } = await takePending();
      if (!checks.length && !logs.length) return;
      let sentChecks = 0;
      let sentLogs = 0;
      try {
        for (const part of chunk(checks, MAX_BATCH)) {
          await hub.post("/relayswitch/checks", { items: part });
          sentChecks += part.length;
          scoresChanged = true;
        }
        for (const part of chunk(logs, MAX_BATCH)) {
          await hub.post("/relayswitch/logs", { items: part });
          sentLogs += part.length;
        }
      } catch (err) {
        // Signed out meanwhile: the data is gone with the sign-in.
        if (await isSignedIn()) {
          await requeue(checks.slice(sentChecks), logs.slice(sentLogs));
          scheduleFlush(FLUSH_MS * 6);
        }
        throw err;
      }
    })().finally(() => {
      flushing = null;
    });
  }
  return flushing;
}

// ---- upload of data saved by older versions ----

/** Read once per worker start: it only changes when the old data is dropped. */
let legacyCache: Promise<LegacyInfo | null> | null = null;

export async function legacyInfo(): Promise<LegacyInfo | null> {
  if (!(await isSignedIn())) return null;
  legacyCache ??= readLegacyInfo();
  legacyCache.catch(() => (legacyCache = null));
  return legacyCache;
}

async function readLegacyInfo(): Promise<LegacyInfo | null> {
  const old = await getLegacy();
  const info: LegacyInfo = {
    profiles: Array.isArray(old.profiles) ? old.profiles.length : 0,
    logs: Array.isArray(old.logs) ? old.logs.length : 0,
    checks: Object.values(old.stats ?? {}).reduce((n, s) => n + (Array.isArray(s?.results) ? s.results.length : 0), 0),
  };
  return info.profiles || info.logs || info.checks ? info : null;
}

/**
 * Proxies saved by RelaySwitch 0.1.x in this browser, one per line, ready to paste into
 * Bulk add on the web panel ("scheme://user:pass@host:port" or "scheme://host:port").
 */
export async function legacyProxyLines(): Promise<string> {
  const old = await getLegacy();
  const list = Array.isArray(old.profiles) ? old.profiles : [];
  return list
    .map((p) => {
      const auth = p.usernameTemplate ? `${p.usernameTemplate}${p.password ? ":" + p.password : ""}@` : "";
      return `${p.scheme || "http"}://${auth}${p.host}:${p.port}`;
    })
    .join("\n");
}

/** Forgets the data of older versions in this browser (after it was moved to the panel). */
export async function dropLegacy(): Promise<void> {
  legacyCache = null;
  await removeLegacy();
}
