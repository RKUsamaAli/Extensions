import type { ProxyProfile, RuntimeState } from "../core/types";
import { formatAgo, formatDuration } from "../core/format";
import { byBestScore, scoreBand } from "../core/score";
import { displayName, ownerLabel } from "../core/profile";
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
let lastStale = new Set<string>();
let lastUsed: Record<string, number> = {};
let shownActive: string | null = null;
let myId: string | null = null;
let unsupported = false;
let signedIn = false;

/** Signed out: only the sign-in form. Signed in: the normal popup plus the account line. */
let panelUrl = "";

function renderAuth(auth: AuthInfo): void {
  signedIn = auth.signedIn;
  myId = auth.user?.id ?? null;
  panelUrl = auth.apiBase.replace(/\/+$/, "") + "/app#proxies";
  $("signin").hidden = signedIn;
  $("acctBtn").hidden = !signedIn;
  if (!signedIn) setAccountMenu(false);
  $("heroMain").hidden = !signedIn;
  $("heroActions").hidden = !signedIn;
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
    renderAccount($("account"), auth, () => {
      setAccountMenu(false);
      void run({ type: "getState" });
    });
    const name = auth.user?.username ?? "";
    $("acctBtn").textContent = (name[0] ?? "?").toUpperCase();
    $("acctBtn").title = name ? `Account: ${name}` : "Account";
  }
}

function setAccountMenu(open: boolean): void {
  $("accountMenu").hidden = !open;
  $("acctBtn").setAttribute("aria-expanded", String(open));
}
$("acctBtn").addEventListener("click", (e) => {
  e.stopPropagation();
  setAccountMenu($("accountMenu").hidden);
});
document.addEventListener("click", (e) => {
  if (!$("accountMenu").hidden && !$("accountMenu").contains(e.target as Node)) setAccountMenu(false);
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") setAccountMenu(false);
});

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
    lastStale = new Set(reply.stale ?? []);
    lastUsed = reply.lastUsed ?? {};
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
  for (const el of document.querySelectorAll<HTMLButtonElement | HTMLInputElement>("#main button, #main input, #heroActions button, #fabRow input, #empty button, #copyDetails")) {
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
  const sorted = profiles
    .filter((p) => !q || p.id === state.activeProfileId || `${displayName(p)} ${p.ownerName ?? ""}`.toLowerCase().includes(q))
    .sort(byBestScore<ProxyProfile>(lastScores, displayName));
  // The selected proxy is always the first card.
  const sel = sorted.findIndex((p) => p.id === state.activeProfileId);
  const shown = sel > 0 ? [sorted[sel]!, ...sorted.slice(0, sel), ...sorted.slice(sel + 1)] : sorted;
  $("noMatch").hidden = !q || shown.some((p) => p.id !== state.activeProfileId);
  $("count").textContent = profiles.length ? `· ${profiles.length}` : "";
  list.replaceChildren(...shown.map((p) => proxyItem(p, p.id === state.activeProfileId, state)));
  // A new selection moves to the first card: bring it into view.
  if (shownActive !== state.activeProfileId) list.scrollTop = 0;
  shownActive = state.activeProfileId;

  const active = profiles.find((p) => p.id === state.activeProfileId);
  const soft = state.status === "error" && !!state.softError;
  // Status band: big state, the proxy, exit IP.
  const eyebrow =
    !state.enabled || state.status === "off" ? "Not protected"
    : state.status === "connected" ? "Protected"
    : state.status === "connecting" ? "Connecting"
    : soft ? "Checking connection"
    : LABELS[state.status];
  $("statusText").textContent = eyebrow;
  $("activeName").textContent = active ? displayName(active) : "No proxy selected";
  $("ipLine").hidden = !state.exitIp;
  $("ipLine").textContent = state.exitIp
    ? `${state.exitIp}${state.latencyMs !== null ? ` · ${formatDuration(state.latencyMs)}` : ""}`
    : "";
  const session = state.sessionId !== null ? `Session ${state.sessionId}` : "";
  const checked = state.exitIp && state.checkedAt ? `checked ${formatAgo(state.checkedAt)}` : "";
  $("detail").textContent = [state.statusDetail, session, checked].filter(Boolean).join(" · ");
  $("powerLabel").textContent = state.enabled ? "Tap to stop" : "Tap to connect";

  const tone = state.status === "connected" ? "ok" : state.status === "connecting" || soft ? "warn" : state.status === "off" ? "" : "bad";
  $("dot").className = "dot" + (tone ? " " + tone : "");
  $("pillText").textContent = soft ? "Checking" : LABELS[state.status];
  $("hero").dataset.state =
    state.status === "connected" || state.status === "connecting" ? state.status : state.status === "off" ? "off" : soft ? "soft" : "bad";

  $("check").hidden = !state.enabled;
  $("newSession").hidden = !(state.enabled && active && usesSession(active.usernameTemplate));
}

search.addEventListener("input", () => {
  if (lastState) render(lastState, lastProfiles);
});
search.addEventListener("keydown", (e) => {
  // Enter switches to the first match.
  if (e.key !== "Enter") return;
  const ids = [...list.querySelectorAll<HTMLElement>(".card")].map((b) => b.dataset.id ?? "");
  const first = ids.find((id) => id !== lastState?.activeProfileId);
  if (first) {
    search.value = "";
    void run({ type: "setActive", id: first });
  }
});

/** One card of the deck: country/type badge, score, name, when it was last used. */
function proxyItem(p: ProxyProfile, checked: boolean, state: RuntimeState): HTMLButtonElement {
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text = "") => {
    const e = document.createElement(tag);
    e.className = cls;
    e.textContent = text;
    return e;
  };
  const b = el("button", "card");
  b.type = "button";
  b.dataset.id = p.id;
  b.setAttribute("role", "radio");
  b.setAttribute("aria-checked", String(checked));
  b.title = `${displayName(p)} · ${p.scheme.toUpperCase()} ${p.host}:${p.port}`;
  const value = lastScores[p.id];
  const score = el("span", `score ${scoreBand(value ?? null)}`, value === null || value === undefined ? "–" : String(value));
  const stale = lastStale.has(p.id);
  if (stale) score.classList.add("stale");
  score.title = value === null || value === undefined ? "Not tested yet" : stale ? `Score ${value}/100 · not checked recently` : `Score ${value}/100`;
  const top = el("div", "card-top");
  top.append(el("span", "cc", (p.country || p.scheme.replace(/\d+$/, "")).toUpperCase().slice(0, 5)), score);
  const used = checked
    ? state.enabled && state.status === "connected" ? "● In use now" : "Selected"
    : lastUsed[p.id] ? `Used ${formatAgo(lastUsed[p.id])}` : "Not used yet";
  const owner = ownerLabel(p, myId);
  b.append(top, el("span", "cname", displayName(p)));
  if (owner) b.append(el("span", "cowner", `👤 ${owner}`));
  b.append(el("span", "cused", used));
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

// Connect answers as soon as the proxy is set; the IP check finishes a moment later.
// Show its result (and any later status change) without a click.
let refreshTimer: ReturnType<typeof setTimeout> | undefined;
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "session" || !["status", "statusDetail", "exitIp", "latencyMs"].some((k) => k in changes)) return;
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    void send({ type: "getState", cached: true })
      .then((r) => {
        if (!r.ok) return;
        lastScores = r.scores;
        lastStale = new Set(r.stale ?? []);
        renderAuth(r.auth);
        render(r.state, r.profiles);
      })
      .catch(() => {});
  }, 150);
});

// First paint from the cache (instant), then fresh data from the server.
void run({ type: "getState", cached: true })
  .then(() => run({ type: "getState" }))
  .then(() => {
  if (!search.hidden) search.focus();
});
