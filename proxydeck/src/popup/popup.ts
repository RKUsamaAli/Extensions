import type { ProxyProfile, RuntimeState } from "../core/types";
import { formatAgo, formatDuration } from "../core/format";
import { byBestScore, scoreBand } from "../core/score";
import { displayName } from "../core/profile";
import { renderUsername, usesSession } from "../core/username";
import { send, type AuthInfo, type Message } from "../shared/messages";
import { renderAccount, renderSignIn } from "../shared/signin";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const toggle = $<HTMLInputElement>("toggle");
const fabToggle = $<HTMLInputElement>("fabToggle");
const list = $("list");
const errorEl = $("error");
const search = $<HTMLInputElement>("search");
const SEARCH_MIN = 5; // search shows only when there are more proxies than this
let lastProfiles: ProxyProfile[] = [];
let lastState: RuntimeState | null = null;
let lastScores: Record<string, number | null> = {};
let unsupported = false;
let signedIn = false;

/** Signed out: only the sign-in form. Signed in: the normal popup plus the account line. */
let panelUrl = "";

function renderAuth(auth: AuthInfo): void {
  signedIn = auth.signedIn;
  panelUrl = auth.apiBase.replace(/\/+$/, "") + "/app#proxies";
  $("signin").hidden = signedIn;
  $("account").hidden = !signedIn;
  $("fabRow").hidden = !signedIn;
  $("pill").hidden = !signedIn;
  $("footer").hidden = !signedIn;
  $("serverError").hidden = !(signedIn && auth.error);
  $("serverError").textContent = signedIn ? (auth.error ?? "") : "";
  if (!signedIn) {
    $("main").hidden = true;
    $("empty").hidden = true;
    $("unsupported").hidden = true;
    renderSignIn($("signin"), auth, () => void run({ type: "getState" }));
  } else {
    renderAccount($("account"), auth, () => void run({ type: "getState" }));
  }
}

const LABELS: Record<RuntimeState["status"], string> = {
  off: "Off",
  connecting: "Connecting…",
  connected: "Connected",
  auth_failed: "Login failed",
  error: "Error",
  conflict: "Blocked by another extension",
};

const BUSY_TEXT: Partial<Record<Message["type"], string>> = {
  setEnabled: "Working…",
  setActive: "Switching…",
  checkIp: "Checking IP…",
  newSession: "Getting a new session…",
};

async function run(msg: Message): Promise<void> {
  setBusy(true, BUSY_TEXT[msg.type]);
  try {
    const reply = await send(msg);
    if (!reply.ok) throw new Error(reply.error);
    errorEl.hidden = true;
    fabToggle.checked = reply.settings.floatingButton;
    lastScores = reply.scores;
    unsupported = !reply.support.canProxy;
    $("unsupported").hidden = !unsupported;
    $("unsupportedText").textContent = !unsupported
      ? ""
      : reply.support.unresponsive
        ? "This browser's proxy setting for extensions doesn't respond (this happens in Orion on iPhone/iPad), so ProxyDeck can't switch proxies here."
        : `This browser can't run ProxyDeck: it has no ${reply.support.missing.join(" or ") || "proxy support"}. Use Chrome, Edge, Brave, Opera or Arc.`;
    $("deviceHelp").hidden = !(unsupported && reply.profiles.length > 0);
    // Auth first: render() reads `signedIn` to decide whether the proxy list is shown.
    renderAuth(reply.auth);
    render(reply.state, reply.profiles);
    $("loading").hidden = true;
  } catch (err) {
    errorEl.textContent = err instanceof Error ? err.message : String(err);
    errorEl.hidden = false;
    const fresh = await send({ type: "getState" });
    if (fresh.ok) {
      renderAuth(fresh.auth);
      render(fresh.state, fresh.profiles);
    }
  } finally {
    $("loading").hidden = true;
    setBusy(false);
    // Nothing to switch on in a browser without proxy support, or while signed out.
    toggle.disabled = unsupported || !signedIn;
    for (const id of ["check", "newSession"]) $<HTMLButtonElement>(id).disabled = unsupported;
  }
}

function setBusy(busy: boolean, text?: string): void {
  $("spinner").hidden = !busy;
  if (busy && text) $("statusText").textContent = text;
  for (const el of document.querySelectorAll<HTMLButtonElement | HTMLInputElement>("#main button, #main input, #fabRow input, #empty button, #copyDetails")) {
    el.disabled = busy;
  }
}

function render(state: RuntimeState, profiles: ProxyProfile[]): void {
  lastProfiles = profiles;
  lastState = state;
  $("empty").hidden = profiles.length > 0 || !signedIn;
  $("main").hidden = profiles.length === 0 || !signedIn;
  toggle.checked = state.enabled;

  search.hidden = profiles.length <= SEARCH_MIN;
  if (search.hidden) search.value = "";
  const q = search.value.trim().toLowerCase();
  // The active proxy always stays in the list. Best score first, so the
  // strongest proxies are at the top.
  const shown = profiles
    .filter((p) => !q || p.id === state.activeProfileId || displayName(p).toLowerCase().includes(q))
    .sort(byBestScore<ProxyProfile>(lastScores, displayName));
  $("noMatch").hidden = !q || shown.some((p) => p.id !== state.activeProfileId);
  $("count").textContent = profiles.length ? `· ${profiles.length}` : "";
  list.replaceChildren(...shown.map((p) => proxyItem(p, p.id === state.activeProfileId)));

  const active = profiles.find((p) => p.id === state.activeProfileId);
  const on = state.enabled && active && (state.status === "connected" || state.status === "connecting");
  $("statusText").textContent = on ? (state.status === "connected" ? "Protected" : "Connecting…") : LABELS[state.status];
  $("activeName").textContent = active ? (state.enabled ? "" : "Selected: ") + displayName(active) : "";
  $("ipLine").textContent = state.exitIp
    ? `IP ${state.exitIp}${state.latencyMs !== null ? ` · ${formatDuration(state.latencyMs)}` : ""}`
    : "";
  const session = state.sessionId !== null ? `Session ${state.sessionId}` : "";
  const checked = state.exitIp && state.checkedAt ? `checked ${formatAgo(state.checkedAt)}` : "";
  $("detail").textContent = [state.statusDetail, session, checked].filter(Boolean).join(" · ");

  // Header pill + power card colours follow the status.
  const tone = state.status === "connected" ? "ok" : state.status === "connecting" ? "warn" : state.status === "off" ? "" : "bad";
  $("dot").className = "dot" + (tone ? " " + tone : "");
  $("pill").className = "pill" + (tone ? " " + tone : "");
  $("pillText").textContent = LABELS[state.status];
  $("hero").dataset.state = state.status === "connected" || state.status === "connecting" ? state.status : state.status === "off" ? "off" : "bad";

  $("check").hidden = !state.enabled;
  $("newSession").hidden = !(state.enabled && active && usesSession(active.usernameTemplate));
}

search.addEventListener("input", () => {
  if (lastState) render(lastState, lastProfiles);
});
search.addEventListener("keydown", (e) => {
  // Enter switches to the first match.
  if (e.key !== "Enter") return;
  const ids = [...list.querySelectorAll<HTMLElement>(".pitem")].map((b) => b.dataset.id ?? "");
  const first = ids.find((id) => id !== lastState?.activeProfileId);
  if (first) {
    search.value = "";
    void run({ type: "setActive", id: first });
  }
});

/** One row of the proxy list: radio mark, name, type and score. */
function proxyItem(p: ProxyProfile, checked: boolean): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "pitem";
  b.dataset.id = p.id;
  b.setAttribute("role", "radio");
  b.setAttribute("aria-checked", String(checked));
  const radio = document.createElement("span");
  radio.className = "radio";
  const name = document.createElement("span");
  name.className = "pname";
  const strong = document.createElement("strong");
  strong.textContent = displayName(p);
  const sub = document.createElement("span");
  sub.textContent = [p.scheme.toUpperCase(), p.country.toUpperCase(), p.city].filter(Boolean).join(" · ");
  name.append(strong, sub);
  const value = lastScores[p.id];
  const score = document.createElement("span");
  score.className = `score ${scoreBand(value ?? null)}`;
  score.textContent = value === null || value === undefined ? "–" : String(value);
  score.title = value === null || value === undefined ? "Not tested yet" : `Score ${value}/100`;
  b.append(radio, name, score);
  b.addEventListener("click", () => {
    if (!checked) void run({ type: "setActive", id: p.id });
  });
  return b;
}

/** Server, port and login of the selected proxy, for the device's own proxy settings. */
function proxyDetails(): string {
  const p = lastProfiles.find((x) => x.id === lastState?.activeProfileId) ?? lastProfiles[0];
  if (!p) return "";
  let username = p.usernameTemplate;
  try {
    username = renderUsername(p.usernameTemplate, {
      session: usesSession(p.usernameTemplate) ? (lastState?.sessionId ?? p.sessionStart) : null,
      country: p.country,
      city: p.city,
    });
  } catch {
    // keep the template as typed
  }
  return [`Server: ${p.host}`, `Port: ${p.port}`, username ? `Username: ${username}` : "", p.password ? `Password: ${p.password}` : ""]
    .filter(Boolean)
    .join("\n");
}

$("copyDetails").addEventListener("click", () => {
  void navigator.clipboard.writeText(proxyDetails()).then(
    () => ($("copyDetails").textContent = "Copied: server, port, username, password"),
    () => ($("copyDetails").textContent = "Couldn't copy. See Options for the details."),
  );
});

fabToggle.addEventListener("change", () =>
  void run({ type: "setSettings", settings: { floatingButton: fabToggle.checked } }),
);

toggle.addEventListener("change", () => void run({ type: "setEnabled", enabled: toggle.checked }));
$("check").addEventListener("click", () => void run({ type: "checkIp" }));
$("newSession").addEventListener("click", () => void run({ type: "newSession" }));
$("options").addEventListener("click", (e) => {
  e.preventDefault();
  void chrome.runtime.openOptionsPage();
});
// Proxies are added, edited and deleted in the web panel (already signed in with the same account).
for (const id of ["manage", "addFirst"]) {
  $(id).addEventListener("click", (e) => {
    e.preventDefault();
    if (panelUrl) void chrome.tabs.create({ url: panelUrl });
    window.close();
  });
}

// First paint from the cache (instant), then fresh data from the server.
void run({ type: "getState", cached: true })
  .then(() => run({ type: "getState" }))
  .then(() => {
  if (!search.hidden) search.focus();
});
