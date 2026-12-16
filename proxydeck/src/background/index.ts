import { displayName, ownerLabel } from "../core/profile";
import { formatDuration } from "../core/format";
import { testIdFromUrl } from "../core/pac";
import { byBestScore } from "../core/score";
import type { ProxyProfile } from "../core/types";
import { nextSession, renderUsername, usesSession } from "../core/username";
import { LOGIN_TRIES_PER_REQUEST, LoginChallenges, refusedStatus, within, WRONG_LOGIN_AFTER_MS } from "../core/auth";
import type { MenuReply, Message, PageMessage, Reply, Settings, SupportInfo } from "../shared/messages";
import type { LoginState } from "../shared/storage";
import {
  activeProfile,
  getLocal,
  getSession,
  getSessionKeys,
  loginState,
  loginStateNow,
  log,
  markUsed,
  profiles as cachedProfiles,
  recordResult,
  runtimeState,
  setLocal,
  setSession,
  who,
} from "../shared/storage";
import { HubError } from "../shared/hub";
import {
  authInfo,
  bootstrap,
  clearLogsRemote,
  isSignedIn,
  loadAll,
  recheckLogin,
  login,
  logout,
  onSignedOut,
  requireSignedIn,
  scheduleFlush,
  signOutLocal,
} from "./sync";
import { cancelTests, runTests } from "./tester";
import { checkExitIp, LoginRefused } from "./ipcheck";
import { trace, traceChallenge } from "./trace";
import { recheckVerdict, refusedText, type RecheckResult } from "../core/recheck";
import { checkErrorText, deviceOnline, isConnectionError } from "../core/netcheck";
import { isDirectUrl, recentlyOk, SITE_ERROR_GRACE_MS } from "../core/health";
import { syncFloatingButton } from "./fab";
import { applyProxy, clearProxy, controlProblem, directHosts, onlyHosts, forgetProxyLogin } from "./proxy";
import { runBrowserCheck, type CheckStep } from "./diagnose";
import { detectSupport, safeListen } from "./support";

// ---- Listeners: all registered synchronously at top level (MV3 rule). ----
// Messaging first, so the popup and options page always get an answer, even
// in a browser that lacks some of the APIs below.

const support = detectSupport();
const failedListeners: string[] = [];
const missingListener = (name: string) => failedListeners.push(name);

chrome.runtime.onMessage.addListener((msg: unknown, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;
  // Content scripts always run in a tab with a web page URL. Our own pages
  // (popup, options, even when options is open in a tab) have our extension
  // URL; some browsers leave url empty for the popup, so no tab counts too.
  // The on-page button gets the restricted handler: names and status only.
  const fromOwnPage = (sender.url ?? "").startsWith(chrome.runtime.getURL("")) || !sender.tab;
  const work = fromOwnPage ? handle(msg as Message) : handlePage(msg as PageMessage);
  work
    .then(sendResponse)
    .catch((err: unknown) => sendResponse({ ok: false, error: errorText(err) }));
  return true; // async response
});

safeListen("webRequest.onAuthRequired", () =>
  chrome.webRequest.onAuthRequired.addListener(
    (details, callback) => {
      // Usually answered right here from memory, like a plain proxy switcher (well under
      // 1 ms); only the first login after the worker started waits for storage.
      const now = answerAuthNow(details);
      if (now) {
        callback?.(now);
        if (details.isProxy) traceChallenge(details, now);
        return;
      }
      void answerAuth(details).then((resp) => {
        callback?.(resp);
        if (details.isProxy) traceChallenge(details, resp);
      });
    },
    { urls: ["<all_urls>"] },
    ["asyncBlocking"],
  ), missingListener);

safeListen("webRequest.onErrorOccurred", () =>
  chrome.webRequest.onErrorOccurred.addListener(
    (details) => void onRequestError(details),
    { urls: ["<all_urls>"], types: ["main_frame"] },
  ), missingListener);

safeListen("webRequest.onCompleted", () =>
  chrome.webRequest.onCompleted.addListener(
    (details) => void onPageLoaded(details),
    { urls: ["<all_urls>"], types: ["main_frame"] },
  ), missingListener);

// The server ended the sign-in: nothing may keep using its proxies.
onSignedOut(async (reason) => {
  const profile = await activeProfile();
  await turnOff("off", reason).catch(() => {});
  if (profile) await forgetProxyLogin(profile).catch(() => {});
});

// The worker restarts often; send anything that was still waiting.
scheduleFlush(1_000);

safeListen("runtime.onStartup", () => chrome.runtime.onStartup.addListener(() => void restore()), missingListener);
safeListen("runtime.onInstalled", () => chrome.runtime.onInstalled.addListener(() => void restore()), missingListener);

const UNRESPONSIVE_MSG =
  "This browser has a proxy setting for extensions, but it doesn't respond, so ProxyDeck can't change the proxy here. " +
  "This happens in Orion on iPhone and iPad. Set the proxy in the device settings instead (Copy proxy details in the popup), " +
  "or use ProxyDeck in Chrome, Edge, Brave, Opera or Arc on a computer.";

/** True when an error means proxy.settings exists but never answered. */
const isUnresponsive = (err: unknown) => /didn't answer proxy\.settings/.test(errorText(err));

async function markUnresponsive(): Promise<never> {
  await setSession({ proxyUnresponsive: true, status: "error", statusDetail: "Proxy setting doesn't respond" });
  await log({ level: "error", event: "proxy_unresponsive", detail: "proxy.settings did not answer" });
  await updateBadge();
  throw new Error(UNRESPONSIVE_MSG);
}

/** Thrown when the browser can't do proxies at all. */
async function assertCanProxy(): Promise<void> {
  if ((await getSession()).proxyUnresponsive) throw new Error(UNRESPONSIVE_MSG);
  if (support.canProxy && !failedListeners.includes("webRequest.onAuthRequired")) return;
  throw new Error(
    `This browser doesn't support what ProxyDeck needs: ${support.missing.join(", ") || "proxy login events"}. ` +
      "Use Chrome, Edge, Brave, Opera or Arc.",
  );
}

// ---- Auth ----

const challenges = new LoginChallenges();

async function answerAuth(
  details: chrome.webRequest.WebAuthenticationChallengeDetails,
): Promise<chrome.webRequest.BlockingResponse> {
  // Never give proxy credentials to a website's own login prompt.
  if (!details.isProxy) return {};

  // A Test all request: answer with the login of the proxy under test.
  const testId = testIdFromUrl(details.url);
  if (testId) return answerTestAuth(testId);

  const quick = answerAuthNow(details);
  if (quick) return quick;
  let { enabled, profile, sessionId } = await loginState();
  // Browser just started: the proxy setting is still on from last time, but the proxies
  // (with their logins) come from the server a moment later. Wait for them (up to 10 s)
  // instead of cancelling the login, which showed as 407 errors or a login pop-up.
  if (enabled && !profile) {
    await within(loadAll(false, true), 10_000, undefined);
    ({ enabled, profile, sessionId } = await loginState());
  }
  return answerWith(details, { enabled, profile, sessionId });
}

/** The answer from memory, or null when it needs to wait (storage not read yet, proxies
 * still loading after a browser start, a Test all request). */
function answerAuthNow(details: chrome.webRequest.WebAuthenticationChallengeDetails): chrome.webRequest.BlockingResponse | null {
  if (!details.isProxy) return {};
  if (testIdFromUrl(details.url)) return null;
  const state = loginStateNow();
  if (!state || (state.enabled && !state.profile)) return null;
  return answerWith(details, state);
}

function answerWith(details: chrome.webRequest.WebAuthenticationChallengeDetails, { enabled, profile, sessionId }: LoginState): chrome.webRequest.BlockingResponse {
  if (!enabled || !profile) return { cancel: true };
  // While ProxyDeck is on, the browser uses only this one proxy, so the challenge is ours
  // even when the browser names the proxy differently (an IP instead of the host name).
  // Not answering here is what made the browser show its own login pop-up.
  if (details.challenger.host.toLowerCase() !== profile.host.toLowerCase()) {
    void log({ level: "info", event: "auth_host", ...who(profile), detail: `challenge from ${details.challenger.host}:${details.challenger.port}` }).catch(() => {});
  }

  // A second challenge for the SAME request means the proxy refused the login. Several
  // requests asking at once is normal. A refusal is often brief (busy proxy), so answer the
  // same request once more, then let only that request fail; never turn the proxy off.
  const n = challenges.attempt(details.requestId);
  let username: string;
  try {
    username = renderUsername(profile.usernameTemplate, {
      session: sessionId,
      country: profile.country,
      city: profile.city,
    });
  } catch (err) {
    void turnOff("error", errorText(err)).catch(() => {});
    return { cancel: true };
  }
  // Answer first; the bookkeeping must not delay the login.
  if (n > 1) void noteRefused(profile, username, n).catch(() => {});
  if (n > LOGIN_TRIES_PER_REQUEST) return { cancel: true };
  return { authCredentials: { username, password: profile.password } };
}

let recoveryTimer: ReturnType<typeof setTimeout> | null = null;

/** The proxy refused the login for a request: show it (soft, a page that loads turns it
 * green), log the first one of a run, and check again in 5 s. The check every minute keeps
 * trying while it lasts. */
async function noteRefused(profile: ProxyProfile, username: string, n: number): Promise<void> {
  const s = await getSession();
  const now = Date.now();
  const since = s.authTroubleSince ?? now;
  const failures = s.authFailures + 1;
  await setSession({
    authFailures: failures,
    authTroubleSince: since,
    ...(s.status === "connected" || s.status === "connecting" || (s.status === "error" && s.softError)
      ? { status: "error" as const, softError: true, statusDetail: refusedStatus(since, now, false) }
      : {}),
  });
  if (failures === 1 || failures % 20 === 0) {
    await log({ level: "warn", event: "auth_refused", ...who(profile), detail: `the proxy refused user ${username} (request asked ${n}x; ${failures} refusals since ${new Date(since).toLocaleTimeString()}) · retrying, the proxy stays on` });
  }
  await updateBadge();
  if (!recoveryTimer) {
    recoveryTimer = setTimeout(() => {
      recoveryTimer = null;
      void runIpCheck();
    }, 5_000);
  }
}

/** The username the browser answers with for this proxy and session, or "" if it can't be made. */
function usernameFor(profile: ProxyProfile, sessionId: number | null): string {
  try {
    return renderUsername(profile.usernameTemplate, { session: sessionId, country: profile.country, city: profile.city });
  } catch {
    return "";
  }
}

/** The server checks the proxy with the same username after the browser got 407.
 * The server records its check and a log line; reload so they show here. */
async function serverRecheck(profile: ProxyProfile, username: string): Promise<RecheckResult | null> {
  if (!username) return null;
  const r = await recheckLogin(profile.id, username);
  if (r) void loadAll(true, true).catch(() => {});
  return r;
}

async function answerTestAuth(id: string): Promise<chrome.webRequest.BlockingResponse> {
  const profiles = await cachedProfiles();
  const p = profiles.find((x) => x.id === id);
  const { testAuthTries } = await getSession();
  await setSession({ testAuthTries: testAuthTries + 1 });
  // A second challenge means the login was refused: give up, the test records it.
  if (!p || testAuthTries >= 1) return { cancel: true };
  try {
    const username = renderUsername(p.usernameTemplate, {
      session: usesSession(p.usernameTemplate) ? p.sessionStart : null,
      country: p.country,
      city: p.city,
    });
    return { authCredentials: { username, password: p.password } };
  } catch {
    return { cancel: true };
  }
}

/**
 * A page loaded. When it came through the proxy (not a local address or the
 * server, which bypass it), that proves the proxy works: remember when, and
 * turn a soft error (failed IP check, one site's error) back to connected.
 */
async function onPageLoaded(details: chrome.webRequest.WebResponseCacheDetails): Promise<void> {
  // A 407 page is the proxy refusing the login, not a page that loaded through it.
  if (details.statusCode === 407) return;
  const s = await getSession();
  if (s.authFailures !== 0) await setSession({ authFailures: 0, authTroubleSince: null });
  if (details.tabId < 0 || details.fromCache) return;
  const { enabled } = await getLocal();
  if (!enabled || isDirectUrl(details.url, await directHosts(), await onlyHosts())) return;
  const now = Date.now();
  if (s.status === "error" && s.softError) {
    await setSession({ lastOkAt: now, status: "connected", statusDetail: s.exitIp ? "" : "Pages are loading" });
    const p = await activeProfile();
    await log({ level: "info", event: "recovered", ...who(p), detail: "pages load through the proxy" });
    // Counts as a working check for the score (the failed IP check counted against it).
    if (p) await recordResult(p.id, { t: now, ok: true, source: "use" });
    await updateBadge();
    // Fill in the exit IP when the last check couldn't.
    if (!s.exitIp) void runIpCheck();
  } else if (!recentlyOk(s.lastOkAt, now, 10_000)) {
    // Written at most every 10 s (storage writes on every page are wasteful).
    await setSession({ lastOkAt: now });
  }
}

// ---- Errors ----

const PROXY_ERRORS = new Set([
  "net::ERR_PROXY_CONNECTION_FAILED",
  "net::ERR_TUNNEL_CONNECTION_FAILED",
  "net::ERR_PROXY_AUTH_UNSUPPORTED",
  "net::ERR_SOCKS_CONNECTION_FAILED",
  "net::ERR_PROXY_CERTIFICATE_INVALID",
]);

const lastUseError = new Map<string, number>();

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
};

async function onRequestError(details: chrome.webRequest.WebResponseErrorDetails): Promise<void> {
  if (!PROXY_ERRORS.has(details.error)) return;
  const { enabled } = await getLocal();
  if (!enabled) return;
  const profile = await activeProfile();
  const { lastOkAt, status } = await getSession();
  // Pages loaded through this proxy moments ago: this one site failed, the proxy is fine.
  if (status === "connected" && recentlyOk(lastOkAt, Date.now(), SITE_ERROR_GRACE_MS)) {
    await log({ level: "warn", event: "site_error", ...who(profile), detail: `${details.error} · ${hostOf(details.url)}` });
    return;
  }
  await setSession({ status: "error", softError: true, statusDetail: details.error.replace("net::", "") });
  if (profile && Date.now() - (lastUseError.get(profile.id) ?? 0) > 30_000) {
    lastUseError.set(profile.id, Date.now());
    await recordResult(profile.id, { t: Date.now(), ok: false, error: details.error.replace("net::", ""), source: "use" });
  }
  await log({ level: "warn", event: "proxy_error", ...who(profile), detail: details.error });
  await updateBadge();
}

// ---- On / off ----

async function turnOn(): Promise<void> {
  // Independent checks, done together.
  const control = controlProblem().then(
    (problem) => ({ problem, err: null as unknown }),
    (err: unknown) => ({ problem: null, err }),
  );
  await requireSignedIn();
  await assertCanProxy();
  const profile = await activeProfile();
  if (!profile) throw new Error("Add a proxy in Options first");

  const { problem, err } = await control;
  if (err) {
    if (isUnresponsive(err)) return markUnresponsive();
    throw err;
  }
  if (problem) {
    await setSession({ status: "conflict", statusDetail: problem });
    await log({ level: "warn", event: "conflict", detail: problem });
    await updateBadge();
    return;
  }

  // Memory is updated at once; the storage writes run alongside setting the proxy.
  const saved = Promise.all([
    setLocal({ enabled: true, activeProfileId: profile.id }),
    markUsed(profile.id),
    setSession({ ...(await sessionPatch(profile)), status: "connecting", statusDetail: "", authFailures: 0, authTroubleSince: null }),
  ]);
  void updateBadge().catch(() => {});

  if (profile.scheme.startsWith("socks") && profile.password) {
    await log({
      level: "warn",
      event: "socks_auth",
      ...who(profile),
      detail: "Chrome can't send a SOCKS username/password; use HTTP or IP allow-listing",
    });
  }

  ipGen++;
  await applyProxy(profile);
  // Memory already has the new state; a failed write only logs (the copy reloads from storage).
  void saved.catch((err: unknown) => log({ level: "warn", event: "save_failed", detail: errorText(err) }).catch(() => {}));
  void log({ level: "info", event: "connect", ...who(profile) }).catch(() => {});
  // Pages can use the proxy now; don't make Connect wait for the IP check (often 0.5-2 s,
  // up to 7 s when an IP service is blocked). The popup shows its result when it's done.
  void runIpCheck().catch(() => {});
}

async function turnOff(status: "off" | "auth_failed" | "error" = "off", detail = ""): Promise<void> {
  ipGen++;
  if (!(await getSession()).proxyUnresponsive) {
    await clearProxy().catch(async (err: unknown) => {
      if (!isUnresponsive(err)) throw err;
      await setSession({ proxyUnresponsive: true });
    });
  }
  await setLocal({ enabled: false });
  await setSession({ status, statusDetail: detail, exitIp: null, latencyMs: null, checkedAt: null });
  await log({ level: status === "off" ? "info" : "error", event: "disconnect", detail });
  await updateBadge();
}

/** The session number this proxy starts with. */
async function sessionPatch(profile: ProxyProfile): Promise<{ sessionId?: number | null }> {
  if (!usesSession(profile.usernameTemplate)) return { sessionId: null };
  const { sessionId } = await getSession();
  if (sessionId === null || sessionId < profile.sessionStart || sessionId > profile.sessionEnd) {
    return { sessionId: profile.sessionStart };
  }
  return {};
}

async function newSession(): Promise<void> {
  const profile = await activeProfile();
  if (!profile || !usesSession(profile.usernameTemplate)) {
    throw new Error("This proxy has no {session} in its username");
  }
  const { sessionId, exitIp } = await getSession();
  const next = nextSession(sessionId, profile.sessionStart, profile.sessionEnd);
  await setSession({ sessionId: next, authFailures: 0, authTroubleSince: null, status: "connecting" });
  ipGen++;
  await applyProxy(profile);
  await log({ level: "info", event: "new_session", ...who(profile), detail: `session ${next}` });
  await runIpCheck();
  const after = await getSession();
  if (exitIp && after.exitIp === exitIp) {
    await log({ level: "warn", event: "ip_unchanged", ...who(profile), detail: exitIp });
    await setSession({ statusDetail: "New session, same IP" });
  }
}

/** Bumped on every connect, switch and disconnect: an IP check that started before is
 * stale (Connect no longer waits for it) and must not show or record its result. */
let ipGen = 0;

async function runIpCheck(): Promise<void> {
  const { enabled } = await getLocal();
  if (!enabled) return;
  const gen = ipGen;
  try {
    const { ip, latencyMs } = await checkExitIp().catch(async (err: unknown) => {
      // A single 407 is often a stale login Chrome kept for this proxy (another username on
      // the same gateway, or an old connection), not a wrong password. Make Chrome forget it
      // and ask again, then check once more before calling it a failure.
      if (!(err instanceof LoginRefused)) {
        // No connection at all (often right after waking from sleep or a network change,
        // before Wi-Fi is back): wait a moment and try once more.
        if (!isConnectionError(errorText(err))) throw err;
        await new Promise((r) => setTimeout(r, 4_000));
        return checkExitIp();
      }
      const p = await activeProfile();
      await log({ level: "info", event: "ip_check_retry", ...who(p), detail: "407 · asking for the login again in 2 s" });
      if (p) await forgetProxyLogin(p).catch(() => {});
      challenges.clear();
      // A busy proxy refuses for a moment: give it time before the second try.
      await new Promise((r) => setTimeout(r, 2_000));
      return checkExitIp();
    });
    if (gen !== ipGen) return;
    await setSession({
      status: "connected",
      statusDetail: "",
      exitIp: ip,
      latencyMs,
      checkedAt: Date.now(),
      authFailures: 0, authTroubleSince: null,
    });
    const p = await activeProfile();
    await log({ level: "info", event: "ip_check", ...who(p), detail: `${ip} · ${formatDuration(latencyMs)}` });
    if (p) await recordResult(p.id, { t: Date.now(), ok: true, ms: latencyMs, ip, source: "use" });
  } catch (err) {
    if (gen !== ipGen) return;
    const { status, lastOkAt } = await getSession();
    const p = await activeProfile();
    await log({ level: "warn", event: "ip_check_failed", ...who(p), detail: errorText(err) });
    // turnOff may already have set auth_failed (or off) during the check.
    // Still 407 after asking for the login again: ask the server to log in with the same
    // username. If it gets in, the proxy and login are fine and only this browser was refused.
    const recheck = err instanceof LoginRefused && p && status !== "auth_failed" && status !== "off"
      ? await serverRecheck(p, usernameFor(p, (await getSession()).sessionId))
      : null;
    const verdict = recheckVerdict(recheck);
    if (status === "auth_failed" || status === "off" || !(await getLocal()).enabled) {
      // keep it
    } else if (verdict === "browser" && p) {
      // Not counted against the proxy. Forget the browser's login and set the proxy again;
      // the check every minute confirms it.
      await setSession({ status: "error", softError: true, statusDetail: "The browser's login failed, the proxy works (checked by the server) · trying again", exitIp: null, latencyMs: null, authFailures: 0, authTroubleSince: null });
      challenges.clear();
      await forgetProxyLogin(p).catch(() => {});
    } else if (verdict === "proxy" && recheck && p) {
      // Both refused. Keep the proxy on (going direct would show the real IP) and keep
      // retrying every minute: a busy proxy recovers, a fixed password comes from the server.
      const now = Date.now();
      const since = (await getSession()).authTroubleSince ?? now;
      const long = now - since >= WRONG_LOGIN_AFTER_MS;
      await setSession({ status: "error", softError: true, authTroubleSince: since, exitIp: null, latencyMs: null, statusDetail: long ? refusedStatus(since, now, true) : `${refusedText(recheck)} · retrying` });
      await recordResult(p.id, { t: Date.now(), ok: false, error: refusedText(recheck), source: "use" });
    } else if (isConnectionError(errorText(err)) && !(await deviceOnline((await getLocal()).apiBase, { onLine: navigator.onLine }))) {
      // This device has no internet right now: not the proxy's fault, so it doesn't count
      // against its score. The check every minute turns it green once the network is back.
      await setSession({ status: "error", softError: true, statusDetail: "No internet connection", exitIp: null, latencyMs: null });
    } else if (!(err instanceof LoginRefused) && recentlyOk(lastOkAt, Date.now())) {
      // Pages load through the proxy, only the IP services didn't answer: it works.
      await setSession({ status: "connected", statusDetail: "Couldn't check the IP · pages are loading", exitIp: null, latencyMs: null });
    } else {
      // Soft: the next page that loads (or the retry every minute) turns it green.
      await setSession({ status: "error", softError: true, statusDetail: checkErrorText(errorText(err)) });
      if (p) await recordResult(p.id, { t: Date.now(), ok: false, error: checkErrorText(errorText(err)), source: "use" });
    }
  }
  await updateBadge();
}

/** Browser start: check the sign-in and load the user's proxies. There is no
 * offline mode: if the server can't be reached, nothing is loaded and the
 * proxy stays off. */
async function connectServer(): Promise<boolean> {
  if (!(await isSignedIn())) return false;
  try {
    await bootstrap();
    await loadAll(true, true);
    return true;
  } catch (err) {
    if (!(err instanceof HubError && err.signsOut)) {
      await setSession({ profiles: [], scores: {}, stats: {}, logs: [], loadedAt: null, listVersion: null, authError: errorText(err) });
    }
    return false;
  }
}

/** Proxy cleared while the server is unreachable; `enabled` stays on so it reconnects later. */
async function waitForServer(detail: string): Promise<void> {
  await clearProxy().catch(() => {});
  await setSession({ status: "error", statusDetail: `${detail} – retrying`, exitIp: null, latencyMs: null, checkedAt: null });
  await updateBadge();
}

let ensuring: Promise<void> | null = null;
/**
 * Keeps every tab working without opening the popup: loads the proxies when they are
 * missing or stale (browser restart, failed start, changes made in the web panel),
 * reconnects a proxy that is meant to be on, and disconnects one that was switched off
 * or deleted in the panel. Runs at start, every minute and on each page menu request.
 */
function ensureReady(): Promise<void> {
  ensuring ??= (async () => {
    if (!support.canProxy || !(await isSignedIn())) return;
    const before = await getSession();
    // Light: only the proxies. Logs and check history load when a page shows them.
    await loadAll(false, true).catch(() => {});
    // Pick up admin changes to the sites that skip the proxy (every 5 minutes).
    if (!before.bootstrapAt || Date.now() - before.bootstrapAt > 5 * 60_000) {
      await bootstrap().catch(() => {});
      const now = await getSession();
      const changed = JSON.stringify([now.bypass, now.proxyOnly]) !== JSON.stringify([before.bypass, before.proxyOnly]);
      const on = (await getLocal()).enabled && now.status === "connected";
      const p = changed && on ? await activeProfile() : null;
      if (p) {
        await applyProxy(p);
        await log({ level: "info", event: "bypass_updated", ...who(p), detail: now.proxyOnly.length ? `only ${now.proxyOnly.length} sites use the proxy` : `${now.bypass.length} sites skip the proxy` });
      }
    }
    const { enabled, activeProfileId } = await getLocal();
    if (!enabled) return;
    const s = await getSession();
    if (s.loadedAt === null) return waitForServer(s.authError ?? "Can't reach the server");
    const list = await cachedProfiles();
    if (activeProfileId && !list.some((p) => p.id === activeProfileId)) {
      return turnOff("error", "This proxy was switched off or deleted in the web panel. Pick another one.");
    }
    // A soft error (IP check / one site) is checked again every minute.
    if (s.status === "error" && s.softError) return runIpCheck();
    const waiting = s.status === "error" && /retrying$/.test(s.statusDetail ?? "");
    if (s.status === "off" || waiting || (before.loadedAt === null && s.status !== "connected" && s.status !== "connecting")) {
      await turnOn().catch((err: unknown) => turnOff("error", errorText(err)));
    }
  })().finally(() => {
    ensuring = null;
  });
  return ensuring;
}

const SYNC_ALARM = "proxydeck-sync";
safeListen("alarms", () => {
  chrome.alarms.create(SYNC_ALARM, { periodInMinutes: 1 });
  chrome.alarms.onAlarm.addListener((a) => {
    if (a.name === SYNC_ALARM) void ensureReady();
  });
}, missingListener);

async function restore(): Promise<void> {
  if (!support.canProxy) {
    await setSession({ status: "error", statusDetail: "Browser not supported" }).catch(() => {});
    return;
  }
  const { enabled, floatingButton } = await getLocal();
  await syncFloatingButton(floatingButton).catch((err: unknown) =>
    log({ level: "warn", event: "fab_sync_failed", detail: errorText(err) }),
  );
  const online = await connectServer();
  if (enabled && !online) {
    // No server, no proxy – but remember it was on: ensureReady() reconnects when the
    // server answers again (every minute, and whenever a page asks).
    if (await isSignedIn()) await waitForServer((await getSession()).authError ?? "Can't reach the server");
    else await turnOff("error", (await getSession()).authError ?? "Sign in to ProxyDeck").catch(() => {});
    return;
  }
  if (enabled) {
    await turnOn().catch((err: unknown) => turnOff("error", errorText(err)));
  } else {
    await updateBadge();
  }
}

// ---- Profiles ----

async function setActive(id: string): Promise<void> {
  const { enabled } = await getLocal();
  const profiles = await cachedProfiles();
  if (!profiles.some((p) => p.id === id)) throw new Error("Profile not found");
  // Memory changes at once; turnOn doesn't wait for the storage writes.
  const saved = Promise.all([setLocal({ activeProfileId: id }), setSession({ sessionId: null }), markUsed(id)]);
  if (enabled) await turnOn();
  await saved;
}

// ---- Messages ----

/** Messages that change the live proxy; blocked while a test run owns it. */
const CHANGES_PROXY = new Set(["setEnabled", "setActive", "newSession", "saveProfile", "menuConnect", "menuOff"]);

async function assertNotTesting(type: string): Promise<void> {
  if (!CHANGES_PROXY.has(type)) return;
  const { testRun } = await getSession();
  if (testRun?.running) throw new Error("Proxy test in progress. Wait for it or cancel it first.");
}

/** Scores come ready from the server (no check history is read or scored here). */
async function scoreInfo(): Promise<{ scores: Record<string, number | null>; stale: string[] }> {
  const { profiles, scores } = await getSessionKeys(["profiles", "scores"]);
  return {
    scores: Object.fromEntries(profiles.map((p) => [p.id, scores[p.id]?.v ?? null])),
    stale: profiles.filter((p) => scores[p.id]?.s).map((p) => p.id),
  };
}

/** Messages that work while signed out. */
const SIGNED_OUT_OK = new Set(["getState", "listProfiles", "getAuth", "login", "logout", "browserCheck", "setSettings"]);

async function handle(msg: Message): Promise<Reply> {
  await assertNotTesting(msg.type);
  if (!SIGNED_OUT_OK.has(msg.type)) await requireSignedIn();
  let check: CheckStep[] | undefined;
  switch (msg.type) {
    case "getAuth":
      break;
    case "getState":
    case "listProfiles":
      // Pages get fresh data from the server; a short cache avoids reloading on every click.
      if (await isSignedIn()) {
        if (msg.type === "getState" && msg.cached && (await getSession()).loadedAt !== null) break;
        await loadAll(msg.type === "listProfiles").catch(async (err: unknown) => {
          if (!(err instanceof HubError && err.signsOut)) await setSession({ authError: errorText(err) });
        });
      }
      break;
    case "login":
      await login(msg.username, msg.password, msg.apiBase).catch(async (err: unknown) => {
        // Signed in but the follow-up checks failed (e.g. update required): don't stay half signed in.
        if (await isSignedIn()) await signOutLocal(errorText(err));
        throw err;
      });
      break;
    case "logout":
      await turnOff().catch(() => {});
      await logout();
      break;
    case "setEnabled":
      if (msg.enabled) await turnOn();
      else await turnOff();
      break;
    case "checkIp":
      await runIpCheck();
      break;
    case "newSession":
      await newSession();
      break;
    case "setActive":
      await setActive(msg.id);
      break;
    case "clearLogs":
      await clearLogsRemote();
      break;
    case "testProxies":
      await assertCanProxy();
      // Runs in the background; the options page follows progress in storage.
      void runTests(msg.ids).catch((err: unknown) => log({ level: "error", event: "test_error", detail: errorText(err) }));
      break;
    case "cancelTests":
      await cancelTests();
      break;
    case "browserCheck":
      check = await runBrowserCheck(failedListeners);
      break;
    case "setSettings":
      if (msg.settings.floatingButton && !chrome.scripting?.registerContentScripts) {
        throw new Error("This browser doesn't support the floating button (scripting API).");
      }
      if (typeof msg.settings.floatingButton === "boolean") {
        await syncFloatingButton(msg.settings.floatingButton);
        await setLocal({ floatingButton: msg.settings.floatingButton });
      }
      if (typeof msg.settings.allUsers === "boolean") {
        await setLocal({ allUsers: msg.settings.allUsers });
        if (await isSignedIn()) await loadAll(true);
      }
      break;
  }
  // All from memory.
  const [{ floatingButton, allUsers, lastUsed }, auth, state, list, scoreData, supportInfo] = await Promise.all([
    getLocal(),
    authInfo(),
    runtimeState(),
    cachedProfiles(),
    scoreInfo(),
    supportReply(),
  ]);
  const settings: Settings = { floatingButton, allUsers };
  return {
    ok: true,
    state,
    profiles: auth.signedIn ? list : [],
    settings,
    ...(auth.signedIn ? scoreData : { scores: {}, stale: [] }),
    lastUsed,
    check,
    support: supportInfo,
    auth,
  };
}

async function supportReply(): Promise<SupportInfo> {
  const { proxyUnresponsive } = await getSession();
  const canProxy = support.canProxy && !failedListeners.includes("webRequest.onAuthRequired") && !proxyUnresponsive;
  const missing = proxyUnresponsive ? ["a working proxy setting (proxy.settings doesn't respond)"] : support.missing;
  return { canProxy, missing, limited: support.limited, unresponsive: proxyUnresponsive };
}

async function handlePage(msg: PageMessage): Promise<MenuReply> {
  await assertNotTesting(msg?.type ?? "");
  const signedIn = await isSignedIn();
  if (!signedIn && msg?.type !== "menu" && msg?.type !== "menuMove" && msg?.type !== "menuSignIn") {
    throw new Error("Sign in to ProxyDeck first.");
  }
  switch (msg?.type) {
    case "menu":
      // Any tab asking for the menu gets loaded proxies and an applied proxy, popup or not.
      if (signedIn) await ensureReady();
      break;
    case "menuSignIn":
      await chrome.runtime.openOptionsPage();
      break;
    case "menuConnect": {
      const profiles = await cachedProfiles();
      if (!profiles.some((p) => p.id === msg.id)) throw new Error("Proxy not found");
      await setLocal({ activeProfileId: msg.id });
      await setSession({ sessionId: null });
      await turnOn();
      break;
    }
    case "menuOff":
      await turnOff();
      break;
    case "menuMove": {
      const side = msg.pos?.side === "left" ? "left" : "right";
      const top = Math.min(95, Math.max(5, Number(msg.pos?.top) || 70));
      await setLocal({ fabPos: { side, top } });
      break;
    }
    default:
      throw new Error("Not allowed");
  }
  const { enabled, fabPos, lastUsed } = await getLocal();
  const me = (await getSession()).auth?.user?.id;
  const profiles = signedIn ? await cachedProfiles() : [];
  const state = await runtimeState();
  const { scores: scoreMap, stale } = signedIn ? await scoreInfo() : { scores: {}, stale: [] as string[] };
  return {
    ok: true,
    menu: {
      signedIn,
      enabled,
      activeId: state.activeProfileId,
      status: state.status,
      softError: !!state.softError,
      exitIp: state.exitIp,
      items: selectedFirst([...profiles].sort(byBestScore<ProxyProfile>(scoreMap, displayName)), state.activeProfileId).map((p) => ({
        id: p.id,
        name: displayName(p),
        score: scoreMap[p.id] ?? null,
        ...(stale.includes(p.id) ? { stale: true } : {}),
        lastUsed: lastUsed[p.id] ?? null,
        ...(ownerLabel(p, me) ? { owner: ownerLabel(p, me) } : {}),
      })),
      pos: fabPos,
    },
  };
}

/** The selected proxy first (so it's always in view), the rest in their order. */
function selectedFirst<T extends { id: string }>(list: T[], id: string | null): T[] {
  const i = id ? list.findIndex((p) => p.id === id) : -1;
  return i <= 0 ? list : [list[i]!, ...list.slice(0, i), ...list.slice(i + 1)];
}

// ---- Badge ----

async function updateBadge(): Promise<void> {
  const { enabled } = await getLocal();
  const { status } = await getSession();
  const profile = await activeProfile();
  const { softError } = await getSession();
  const soft = status === "error" && softError;
  const bad = !soft && (status === "error" || status === "auth_failed" || status === "conflict");
  const text = bad ? "!" : soft ? "…" : enabled ? ((profile ? displayName(profile)[0]?.toUpperCase() : undefined) ?? "ON") : "";
  await chrome.action.setBadgeText({ text });
  await chrome.action.setBadgeBackgroundColor({ color: bad ? "#DC2626" : soft ? "#B45309" : "#0B7F78" });
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
