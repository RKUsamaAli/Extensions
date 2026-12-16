import type { ProxyProfile } from "../core/types";
import { BYPASS_LIST } from "../shared/config";
import { callApi } from "../shared/api";
import { apiHost } from "../core/hubdata";
import { getLocal, getSession } from "../shared/storage";
import { BROWSER_BYPASS, bypassRules } from "../core/bypass";
import { buildOnlyPac, pacTarget } from "../core/pac";
import { trace } from "./trace";
import { renderUsername } from "../core/username";
import { passwordTag } from "../core/trace";

type ProxyValue = chrome.proxy.ProxyConfig;

export function getProxySettings(): Promise<chrome.types.ChromeSettingGetResultDetails> {
  return callApi("proxy.settings.get", (cb) => chrome.proxy.settings.get({ incognito: false }, cb));
}

export function setProxySettings(value: ProxyValue): Promise<void> {
  return callApi("proxy.settings.set", (cb) => chrome.proxy.settings.set({ scope: "regular", value }, () => cb()));
}

export function clearProxySettings(): Promise<void> {
  return callApi("proxy.settings.clear", (cb) => chrome.proxy.settings.clear({ scope: "regular" }, () => cb()));
}

/** Null when we may control the proxy, else a reason to show the user. */
export async function controlProblem(): Promise<string | null> {
  const { levelOfControl } = await getProxySettings();
  if (levelOfControl === "controlled_by_other_extensions") {
    return "Another extension controls the proxy";
  }
  if (levelOfControl === "not_controllable") {
    return "Proxy is locked by browser policy";
  }
  return null;
}

/** Chrome remembers a proxy's login (per host:port) and keeps its connections
 * open, so after a username or session change it would keep using the old
 * login and the old exit IP. Clearing the proxy host's site data also clears
 * the HTTP auth cache and closes open connections, which makes Chrome ask
 * for the login again. Only the proxy's own host is targeted, so the
 * user's sites and cookies are left alone. Best effort: a browser without
 * this API (or one that doesn't answer) just skips it. */
export async function forgetProxyLogin(profile: ProxyProfile): Promise<void> {
  // Chrome's saved login for this proxy is unknown now (a test may answer with another one).
  appliedLogin.delete(`${profile.host}:${profile.port}`);
  if (!chrome.browsingData?.remove) return;
  const origins = [`http://${profile.host}`, `https://${profile.host}`];
  const ok = await callApi("browsingData.remove", (cb) => chrome.browsingData.remove({ origins }, { cookies: true }, () => cb()), 4000).then(
    () => true,
    () => false,
  );
  void trace(`browser's saved login for ${profile.host} ${ok ? "cleared" : "could not be cleared"}`, profile).catch(() => {});
}

/** Hosts that must never go through the user's proxy (the OrbitHub server). */
export async function directHosts(): Promise<string[]> {
  const host = apiHost((await getLocal()).apiBase);
  const { bypass } = await getSession();
  return [...(host ? [host] : []), ...BROWSER_BYPASS, ...(bypass ?? [])];
}

/** Sites that use the proxy in "only these sites" mode; empty = every site. */
export async function onlyHosts(): Promise<string[]> {
  return (await getSession()).proxyOnly ?? [];
}

/** The login Chrome has saved per proxy (host:port), as far as this worker knows. */
const appliedLogin = new Map<string, string>();

function loginKey(profile: ProxyProfile, sessionId: number | null): string {
  let user: string;
  try {
    user = renderUsername(profile.usernameTemplate, { session: sessionId, country: profile.country, city: profile.city });
  } catch {
    user = `?${Math.random()}`;
  }
  return `${user}\n${passwordTag(profile.password)}`;
}

export async function applyProxy(profile: ProxyProfile): Promise<void> {
  await clearProxySettings();
  // Clearing the saved login closes Chrome's open connections and costs an extra login round
  // trip on the next page. Only needed when the login changed (another session number, a new
  // password); a static proxy keeps its login and its warm connections.
  const key = `${profile.host}:${profile.port}`;
  const login = loginKey(profile, (await getSession()).sessionId);
  if (appliedLogin.get(key) !== login) {
    await forgetProxyLogin(profile);
    appliedLogin.set(key, login);
  }
  const only = await onlyHosts();
  const version = chrome.runtime.getManifest().version;
  if (only.length) {
    await setProxySettings({ mode: "pac_script", pacScript: { data: buildOnlyPac(pacTarget(profile), only, await directHosts()), mandatory: false } });
    void trace(`proxy set: ${pacTarget(profile)} for ${only.length} site(s) only (PAC) · extension ${version}`, profile).catch(() => {});
    return;
  }
  await setProxySettings({
    mode: "fixed_servers",
    rules: {
      singleProxy: { scheme: profile.scheme, host: profile.host, port: profile.port },
      bypassList: [...BYPASS_LIST, ...bypassRules(await directHosts())],
    },
  });
  void trace(`proxy set: ${profile.scheme} ${profile.host}:${profile.port} for every site · extension ${version}`, profile).catch(() => {});
}

export async function clearProxy(): Promise<void> {
  await clearProxySettings();
}
