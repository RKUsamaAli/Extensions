import type { ProxyProfile } from "../core/types";
import { BYPASS_LIST } from "../shared/config";
import { callApi } from "../shared/api";
import { apiHost } from "../core/hubdata";
import { getLocal, getSession } from "../shared/storage";
import { BROWSER_BYPASS, bypassRules } from "../core/bypass";
import { buildOnlyPac, pacTarget } from "../core/pac";
import { trace } from "./trace";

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

export async function applyProxy(profile: ProxyProfile): Promise<void> {
  await clearProxySettings();
  await forgetProxyLogin(profile);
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
