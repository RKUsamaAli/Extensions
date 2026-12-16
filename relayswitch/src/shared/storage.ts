import type { IpReputation } from "../core/reputation";
import type { CheckResult, LogEntry, ProxyProfile, ProxyStats, RuntimeState } from "../core/types";
import { newClientId, type ServerCheck } from "../core/hubdata";
import { displayName } from "../core/profile";
import { callApi } from "./api";
import { DEFAULT_API_BASE, LOG_LIMIT } from "./config";
import type { AuthInfo } from "./messages";

// local: survives restarts. Only settings and the sign-in live here.
// Proxies, scores and logs belong to the server; they are cached in session
// storage (cleared when the browser closes, never readable by content scripts).
interface LocalData {
  enabled: boolean;
  activeProfileId: string | null;
  floatingButton: boolean;
  /** On-page button position: which edge, and distance from the top in %. */
  fabPos: { side: "left" | "right"; top: number };
  /** ext-hub server address. */
  apiBase: string;
  /** Random id of this install, sent as X-Device-Id. */
  deviceId: string;
  /** Long-lived token used only to get access tokens. Null = signed out. */
  refreshToken: string | null;
}

interface SessionData {
  sessionId: number | null;
  authFailures: number;
  status: RuntimeState["status"];
  statusDetail: string;
  exitIp: string | null;
  checkedAt: number | null;
  latencyMs: number | null;
  /** Progress of a Test all / Test run, shown on the options page. */
  testRun: TestRun | null;
  /** Login challenges seen for the proxy under test. */
  testAuthTries: number;
  /** The browser has proxy.settings but it never answers (e.g. Orion on iOS).
   * Remembered until the browser restarts so we don't wait again each time. */
  proxyUnresponsive: boolean;
  /** The red status comes from the IP check or one site's error, not from the proxy
   * login or setup: a page that loads through the proxy turns it green again.
   * Any status change that doesn't set it clears it (see setSession). */
  softError: boolean;
  /** Sites that skip the proxy, from the server (admin list), and when it was loaded. */
  bypass: string[];
  /** "Only these sites use the proxy" (admin setting); empty = every site except `bypass`. */
  proxyOnly: string[];
  bootstrapAt: number | null;
  /** Last time a page loaded through the proxy (proof that it works). */
  lastOkAt: number | null;
  /** Admin setting: write login trace lines (off = no per-request listeners). */
  loginTrace: boolean;
  /** The login Chrome has saved per proxy (host:port → username + password tag). Kept for the
   * browser session like Chrome's own login cache, so a worker restart doesn't clear it again. */
  appliedLogins: Record<string, string>;
  /** Since when the proxy has been refusing the login (null = it isn't). */
  authTroubleSince: number | null;

  // ---- server sign-in and cached server data ----
  accessToken: string | null;
  accessExpiresAt: number | null;
  /** Signed-in user and access, from the last bootstrap. */
  auth: AuthInfo | null;
  /** Why the last sign-in ended or failed, shown on the sign-in form. */
  authError: string | null;
  profiles: ProxyProfile[];
  /** Score per proxy id, worked out by the server: value 0..100 (null = never checked), stale = old. */
  scores: Record<string, { v: number | null; s?: boolean }>;
  /** Check history per proxy id, used for the score. */
  stats: Record<string, ProxyStats>;
  /** Exit IP reputation by IP, from the server (only when an admin switched it on). */
  ipInfo: Record<string, IpReputation>;
  logs: LogEntry[];
  /** Version of the stored proxy list and scores: the server answers "unchanged" for it,
   * so the check every minute sends and parses almost nothing. */
  listVersion: string | null;
  /** When profiles/stats/logs were last loaded from the server. */
  loadedAt: number | null;
  /** Not yet sent to the server. */
  pendingChecks: ServerCheck[];
  pendingLogs: LogEntry[];
}

export interface TestRun {
  running: boolean;
  done: number;
  total: number;
  currentId: string | null;
  cancelled: boolean;
  startedAt: number;
}

const LOCAL_DEFAULTS: LocalData = {
  enabled: false,
  activeProfileId: null,
  floatingButton: false,
  fabPos: { side: "right", top: 50 }, // CitaMate's button defaults to 70%: keep them apart
  apiBase: DEFAULT_API_BASE,
  deviceId: "",
  refreshToken: null,
};

const SESSION_DEFAULTS: SessionData = {
  sessionId: null,
  authFailures: 0,
  status: "off",
  statusDetail: "",
  exitIp: null,
  checkedAt: null,
  latencyMs: null,
  testRun: null,
  testAuthTries: 0,
  bypass: [],
  proxyOnly: [],
  bootstrapAt: null,
  proxyUnresponsive: false,
  softError: false,
  lastOkAt: null,
  loginTrace: false,
  appliedLogins: {},
  authTroubleSince: null,
  accessToken: null,
  accessExpiresAt: null,
  auth: null,
  authError: null,
  profiles: [],
  scores: {},
  stats: {},
  ipInfo: {},
  logs: [],
  listVersion: null,
  loadedAt: null,
  pendingChecks: [],
  pendingLogs: [],
};

/** Keys older versions kept in storage.local; read once for the upload. */
export const LEGACY_KEYS = ["profiles", "logs", "stats"] as const;

// ---- copies in memory ----
// Only the worker writes these storage areas (pages read through messages, the options page
// only reads big entries directly), so it keeps a copy of everything but the big entries in
// memory. Reads then cost nothing: a connect used to wait for dozens of storage reads (~1 ms
// each), and every page load and proxy login read storage again.
let localCopy: LocalData | null = null;
let localGen = 0;
let localLoading: Promise<LocalData> | null = null;

/** The settings now, without waiting; null until they were read once. */
export function localNow(): LocalData | null {
  return localCopy ? { ...localCopy } : null;
}

export async function getLocal(): Promise<LocalData> {
  if (localCopy) return { ...localCopy };
  localLoading ??= (async () => {
    const gen = localGen;
    const data = await callApi<Record<string, unknown>>("storage.local.get", (cb) => chrome.storage.local.get(LOCAL_DEFAULTS as unknown as Record<string, unknown>, cb));
    const value = { ...LOCAL_DEFAULTS, ...(data ?? {}) } as LocalData;
    // Written meanwhile: this read may be older than the write, so don't keep it.
    if (gen === localGen) localCopy = value;
    return value;
  })().finally(() => {
    localLoading = null;
  });
  return { ...(await localLoading) };
}

export async function setLocal(patch: Partial<LocalData>): Promise<void> {
  localGen++;
  if (localCopy) Object.assign(localCopy, patch);
  try {
    await callApi("storage.local.set", (cb) => chrome.storage.local.set(patch, () => cb()));
  } catch (err) {
    localCopy = null; // unknown now: read it again next time
    throw err;
  }
}

/** The id of this install; created once. */
export async function deviceId(): Promise<string> {
  const { deviceId: id } = await getLocal();
  if (id) return id;
  const fresh = crypto.randomUUID();
  await setLocal({ deviceId: fresh });
  return fresh;
}

export interface LegacyData {
  profiles?: ProxyProfile[];
  logs?: LogEntry[];
  stats?: Record<string, ProxyStats>;
}

export async function getLegacy(): Promise<LegacyData> {
  const data = await callApi<Record<string, unknown>>("storage.local.get", (cb) => chrome.storage.local.get([...LEGACY_KEYS], cb));
  return (data ?? {}) as LegacyData;
}

export async function removeLegacy(): Promise<void> {
  await callApi("storage.local.remove", (cb) => chrome.storage.local.remove([...LEGACY_KEYS], () => cb()));
}

// Some browsers have no storage.session; fall back to memory there.
const memorySession: Partial<SessionData> = {};
const hasSessionStorage = () => {
  try {
    return typeof chrome.storage?.session?.get === "function";
  } catch {
    return false;
  }
};

/** Big entries (logs, check history): never kept in memory, read only where they are used.
 * Reading them on every getSession made each proxy login answer read megabytes. */
const BIG_KEYS = ["logs", "pendingLogs", "stats", "ipInfo", "pendingChecks"] as const;
/** Not part of getSession() (read with getSessionKeys), but kept in memory. */
const LIST_KEYS = ["profiles", "scores"] as const;
type BigKey = (typeof BIG_KEYS)[number];
type ListKey = (typeof LIST_KEYS)[number];
export type LightSession = Omit<SessionData, BigKey | ListKey>;
type CopiedSession = Omit<SessionData, BigKey>;
const isBig = (k: string) => (BIG_KEYS as readonly string[]).includes(k);
const isList = (k: string) => (LIST_KEYS as readonly string[]).includes(k);
const COPY_DEFAULTS = Object.fromEntries(Object.entries(SESSION_DEFAULTS).filter(([k]) => !isBig(k))) as CopiedSession;

let sessionCopy: CopiedSession | null = null;
let sessionGen = 0;
let sessionLoading: Promise<CopiedSession> | null = null;

function loadSessionCopy(): Promise<CopiedSession> {
  if (sessionCopy) return Promise.resolve(sessionCopy);
  sessionLoading ??= (async () => {
    const gen = sessionGen;
    const data = hasSessionStorage()
      ? await callApi<Record<string, unknown>>("storage.session.get", (cb) =>
          chrome.storage.session.get(COPY_DEFAULTS as unknown as Record<string, unknown>, cb),
        )
      : pick(memorySession, Object.keys(COPY_DEFAULTS));
    const value = { ...COPY_DEFAULTS, ...(data ?? {}) } as CopiedSession;
    if (gen === sessionGen) sessionCopy = value;
    return value;
  })().finally(() => {
    sessionLoading = null;
  });
  return sessionLoading;
}

function lightOf(c: CopiedSession): LightSession {
  const out = { ...c } as Partial<CopiedSession>;
  for (const k of LIST_KEYS) delete out[k];
  return out as LightSession;
}

/** The session state now (without proxies and big entries), without waiting; null until read once. */
export function sessionNow(): LightSession | null {
  return sessionCopy ? lightOf(sessionCopy) : null;
}

/** Everything except the proxy list and the big entries (see getSessionKeys). */
export async function getSession(): Promise<LightSession> {
  return lightOf(await loadSessionCopy());
}

/** Only the given entries. */
export async function getSessionKeys<K extends keyof SessionData>(keys: readonly K[]): Promise<Pick<SessionData, K>> {
  const copy = await loadSessionCopy();
  const out = {} as Pick<SessionData, K>;
  const big = keys.filter((k) => isBig(k as string));
  for (const k of keys) if (!isBig(k as string)) out[k] = copy[k as keyof CopiedSession] as SessionData[K];
  if (!big.length) return out;
  const defaults = Object.fromEntries(big.map((k) => [k, SESSION_DEFAULTS[k]]));
  const data = hasSessionStorage()
    ? await callApi<Record<string, unknown>>("storage.session.get", (cb) => chrome.storage.session.get(defaults, cb))
    : pick(memorySession, big as readonly string[]);
  return { ...out, ...defaults, ...(data ?? {}) } as Pick<SessionData, K>;
}

function pick(o: object, keys: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(o).filter(([k]) => keys.includes(k)));
}

export async function setSession(patch: Partial<SessionData>): Promise<void> {
  // A new status is a hard one unless the caller says otherwise.
  if ("status" in patch && !("softError" in patch)) patch = { ...patch, softError: false };
  sessionGen++;
  if (sessionCopy) for (const [k, v] of Object.entries(patch)) if (!isBig(k)) (sessionCopy as Record<string, unknown>)[k] = v;
  if (!hasSessionStorage()) {
    Object.assign(memorySession, patch);
    return;
  }
  try {
    await callApi("storage.session.set", (cb) => chrome.storage.session.set(patch, () => cb()));
  } catch (err) {
    sessionCopy = null;
    throw err;
  }
}

// ---- what the proxy login answer needs ----

export interface LoginState {
  enabled: boolean;
  profile: ProxyProfile | null;
  sessionId: number | null;
}

function loginOf(local: LocalData, s: CopiedSession): LoginState {
  const profile = s.profiles.find((p) => p.id === local.activeProfileId) ?? s.profiles[0] ?? null;
  return { enabled: local.enabled, profile, sessionId: s.sessionId };
}

/** The login answer right now, from memory (no waiting at all); null until storage was read once. */
export function loginStateNow(): LoginState | null {
  return localCopy && sessionCopy ? loginOf(localCopy, sessionCopy) : null;
}

export async function loginState(): Promise<LoginState> {
  const [local, s] = await Promise.all([getLocal(), loadSessionCopy()]);
  return loginOf(local, s);
}

// Read both once when the worker starts, so the first login answer doesn't wait.
void getLocal().catch(() => {});
void loadSessionCopy().catch(() => {});

/** Forget every piece of server data held by this browser. */
export async function clearServerData(): Promise<void> {
  await setSession({
    accessToken: null,
    accessExpiresAt: null,
    auth: null,
    profiles: [],
    scores: {},
    stats: {},
    ipInfo: {},
    logs: [],
    listVersion: null,
    loadedAt: null,
    pendingChecks: [],
    pendingLogs: [],
  });
}

export async function profiles(): Promise<ProxyProfile[]> {
  return (await getSessionKeys(["profiles"])).profiles;
}

export async function activeProfile(): Promise<ProxyProfile | null> {
  const { activeProfileId } = await getLocal();
  const list = await profiles();
  return list.find((p) => p.id === activeProfileId) ?? list[0] ?? null;
}

/** Log fields that tie an entry to a proxy. */
export function who(profile: ProxyProfile | null | undefined): Pick<LogEntry, "profile" | "profileId"> {
  return profile ? { profile: displayName(profile), profileId: profile.id } : {};
}

const KEEP_RESULTS = 50;

// Log and stats updates are read-modify-write; run them one at a time so
// concurrent events (e.g. during Test all) don't overwrite each other.
let queue: Promise<unknown> = Promise.resolve();
export function serial<T>(fn: () => Promise<T>): Promise<T> {
  const next = queue.then(fn, fn);
  queue = next.catch(() => {});
  return next;
}

/** Called after something was queued for the server (the worker schedules a flush). */
let queued: () => void = () => {};
export function onQueued(fn: () => void): void {
  queued = fn;
}

/** Signed in = there is a refresh token. Nothing is recorded while signed out. */
async function signedIn(): Promise<boolean> {
  return !!(await getLocal()).refreshToken;
}

export function recordResult(profileId: string, result: CheckResult): Promise<void> {
  return serial(async () => {
    if (!(await signedIn())) return;
    const { stats, pendingChecks } = await getSessionKeys(["stats", "pendingChecks"]);
    const entry = stats[profileId] ?? { results: [] };
    entry.results = [...entry.results, result].slice(-KEEP_RESULTS);
    stats[profileId] = entry;
    await setSession({ stats, pendingChecks: [...pendingChecks, { ...result, proxyId: profileId, id: newClientId() }] });
    queued();
  });
}

export function dropStats(profileId: string): Promise<void> {
  return serial(async () => {
    const { stats, pendingChecks } = await getSessionKeys(["stats", "pendingChecks"]);
    delete stats[profileId];
    await setSession({ stats, pendingChecks: pendingChecks.filter((c) => c.proxyId !== profileId) });
  });
}

export function clearLogsLocal(): Promise<void> {
  logBuffer = [];
  return serial(() => setSession({ logs: [], pendingLogs: [] }));
}

// Log lines are written in batches: each write rewrites the whole stored log (up to 2000
// lines), and a connect writes several lines at once, which made other storage reads wait.
const LOG_BATCH_MS = 250;
let logBuffer: LogEntry[] = [];
let logBatch: Promise<void> | null = null;

/** Adds a log line. Resolves once it is stored (with the other lines of its batch). */
export function log(entry: Omit<LogEntry, "t">): Promise<void> {
  logBuffer.push({ id: newClientId(), t: Date.now(), ...entry });
  logBatch ??= new Promise<void>((resolve) => setTimeout(resolve, LOG_BATCH_MS)).then(() => {
    logBatch = null;
    return writeLogs();
  });
  return logBatch;
}

function writeLogs(): Promise<void> {
  return serial(async () => {
    const items = logBuffer;
    logBuffer = [];
    if (!items.length || !(await signedIn())) return;
    const { logs, pendingLogs } = await getSessionKeys(["logs", "pendingLogs"]);
    await setSession({ logs: [...logs, ...items].slice(-LOG_LIMIT), pendingLogs: [...pendingLogs, ...items].slice(-LOG_LIMIT) });
    queued();
  });
}

/** Takes what is waiting to be sent; put it back with requeue() if sending fails. */
export function takePending(): Promise<{ checks: ServerCheck[]; logs: LogEntry[] }> {
  return serial(async () => {
    const { pendingChecks, pendingLogs } = await getSessionKeys(["pendingChecks", "pendingLogs"]);
    if (pendingChecks.length || pendingLogs.length) await setSession({ pendingChecks: [], pendingLogs: [] });
    return { checks: pendingChecks, logs: pendingLogs };
  });
}

export function requeue(checks: ServerCheck[], logs: LogEntry[]): Promise<void> {
  return serial(async () => {
    const s = await getSessionKeys(["pendingChecks", "pendingLogs"]);
    await setSession({
      pendingChecks: [...checks, ...s.pendingChecks].slice(-LOG_LIMIT),
      pendingLogs: [...logs, ...s.pendingLogs].slice(-LOG_LIMIT),
    });
  });
}

export async function runtimeState(): Promise<RuntimeState> {
  const local = await getLocal();
  const session = await getSession();
  const profile = await activeProfile();
  return {
    enabled: local.enabled,
    activeProfileId: profile?.id ?? null,
    sessionId: session.sessionId,
    status: session.status,
    statusDetail: session.statusDetail,
    exitIp: session.exitIp,
    checkedAt: session.checkedAt,
    latencyMs: session.latencyMs,
    softError: session.status === "error" && session.softError,
  };
}
