// On-page ProxyDeck button. Lives in a closed shadow root so the page can't
// read or restyle it, and ignores synthetic (page-generated) events.
import ICON_SVG from "../../static/brand/icon.svg";
import { scoreBand } from "../core/score";
import { formatAgo } from "../core/format";
import type { FabPos, MenuReply, MenuState, PageMessage } from "../shared/messages";

declare global {
  interface Window {
    __proxydeckFab?: boolean;
  }
}

function mount(): void {
  const host = document.createElement("proxydeck-fab");
  host.style.cssText = "all: initial; position: fixed; z-index: 2147483646;";
  const root = host.attachShadow({ mode: "closed" });
  root.innerHTML = `<style>${CSS}</style>
    <button class="fab is-off" part="fab" aria-label="ProxyDeck: switch proxy" aria-haspopup="menu" aria-expanded="false">
      <span class="fab-icon">${DECK}</span><span class="fab-label"></span>
    </button>
    <div class="menu" role="menu" hidden>
      <div class="head" data-state="off">
        <div class="head-top"><span class="brand">${ICON}</span><strong>ProxyDeck</strong>
          <label class="sw" title="Proxy on/off"><input class="toggle" type="checkbox" role="switch" aria-label="Proxy on/off"><span></span></label></div>
        <div class="head-status"></div>
        <div class="head-name"></div>
        <div class="ip"></div>
      </div>
      <input class="search" type="search" placeholder="Search proxies" aria-label="Search proxies" hidden>
      <div class="loading" hidden><span class="spin"></span><span class="loading-text">Loading…</span></div>
      <div class="items"></div>
      <div class="nomatch" hidden>No matching proxies</div>
      <div class="err" hidden></div>
    </div>`;
  document.documentElement.append(host);

  const fab = root.querySelector<HTMLButtonElement>(".fab")!;
  const menu = root.querySelector<HTMLDivElement>(".menu")!;
  const items = root.querySelector<HTMLDivElement>(".items")!;
  const ipEl = root.querySelector<HTMLSpanElement>(".ip")!;
  const errEl = root.querySelector<HTMLDivElement>(".err")!;
  const fabLabel = root.querySelector<HTMLSpanElement>(".fab-label")!;
  const head = root.querySelector<HTMLDivElement>(".head")!;
  const headStatus = root.querySelector<HTMLDivElement>(".head-status")!;
  const headName = root.querySelector<HTMLDivElement>(".head-name")!;
  const toggle = root.querySelector<HTMLInputElement>(".toggle")!;
  const sw = root.querySelector<HTMLLabelElement>(".sw")!;
  let last: MenuState | null = null;
  const search = root.querySelector<HTMLInputElement>(".search")!;
  const loading = root.querySelector<HTMLDivElement>(".loading")!;
  const loadingText = root.querySelector<HTMLSpanElement>(".loading-text")!;
  const noMatch = root.querySelector<HTMLDivElement>(".nomatch")!;
  const SEARCH_MIN = 5; // search shows only when there are more proxies than this

  let pos: FabPos = { side: "right", top: 70 };
  let busy = false;

  /**
   * Shown position: the saved one, moved aside when CitaMate's button sits at the same
   * spot (both default to the right edge) – display only, the saved position is unchanged.
   */
  const shownTop = (): string => {
    const cm = document.querySelector<HTMLElement>('[data-testid="citamate-fab"]');
    if (!cm) return `${pos.top}%`;
    const r = cm.getBoundingClientRect();
    const sameSide = pos.side === "right" ? r.left > window.innerWidth / 2 : r.right < window.innerWidth / 2;
    const ours = (pos.top / 100) * window.innerHeight;
    // CitaMate's button (50px) has its small quick-fill button under it (to ~95px): keep clear of both.
    if (!sameSide || ours <= r.top - 60 || ours >= r.top + 104) return `${pos.top}%`;
    const shift = r.top + 104 + 50 < window.innerHeight ? r.top + 104 : r.top - 64;
    return `${Math.max(4, shift)}px`;
  };
  const place = () => {
    host.style.top = shownTop();
    host.style.left = pos.side === "left" ? "14px" : "";
    host.style.right = pos.side === "right" ? "14px" : "";
    host.classList.toggle("left", pos.side === "left");
    menu.classList.toggle("left", pos.side === "left");
    fitMenu();
  };
  /** Opens towards the side with more room and caps the height to it (scrolls inside). */
  const fitMenu = () => {
    const r = fab.getBoundingClientRect();
    const below = window.innerHeight - r.bottom - 18;
    const above = r.top - 18;
    const up = above > below;
    menu.classList.toggle("up", up);
    menu.style.maxHeight = `${Math.max(140, Math.min(320, up ? above : below))}px`;
  };
  window.addEventListener("resize", () => place());
  // CitaMate adds its button a moment after load: make way once it is there.
  setTimeout(() => place(), 1500);

  async function call(msg: PageMessage): Promise<MenuState | null> {
    try {
      const reply = (await chrome.runtime.sendMessage(msg)) as MenuReply;
      if (!reply.ok) throw new Error(reply.error);
      errEl.hidden = true;
      return reply.menu;
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err);
      // Extension reloaded or removed: this copy is orphaned, take it down.
      if (/context invalidated/i.test(text)) {
        host.remove();
        return null;
      }
      errEl.textContent = text;
      errEl.hidden = false;
      return null;
    }
  }

  function render(m: MenuState): void {
    pos = m.pos;
    place();
    last = m;
    const tone = !m.enabled ? "off" : m.status === "connected" ? "ok" : m.status === "connecting" || m.softError ? "warn" : "bad";
    const active = m.items.find((i) => i.id === m.activeId);
    // The button: a status pill with the proxy's name while on, a small round button while off.
    fab.className = "fab" + (m.enabled && active ? " tone-" + tone : " is-off") + (fab.classList.contains("working") ? " working" : "");
    fabLabel.textContent = m.enabled && active ? active.name : "";
    fab.title = m.enabled && active ? `ProxyDeck: ${active.name} (${STATUS_TEXT[tone] ?? ""})` : "ProxyDeck: off";
    // Menu header: status, proxy, exit IP and the on/off switch.
    head.dataset.state = tone;
    headStatus.textContent = STATUS_TEXT[tone] ?? "";
    headName.textContent = active ? active.name : m.signedIn ? "No proxy selected" : "";
    ipEl.textContent = m.enabled && m.exitIp ? m.exitIp : m.enabled ? "" : "Direct connection";
    toggle.checked = m.enabled;
    toggle.disabled = !m.signedIn || !m.items.length;
    sw.hidden = !m.signedIn;

    const rows: HTMLButtonElement[] = [];
    const row = (label: string, selected: boolean, onPick: () => void, score?: number | null, detail?: string) => {
      const b = document.createElement("button");
      b.className = "item" + (selected ? " sel" : "");
      b.setAttribute("role", "menuitemradio");
      b.setAttribute("aria-checked", String(selected));
      b.dataset.name = (label + " " + (detail ?? "")).toLowerCase();
      const name = document.createElement("span");
      name.className = "name";
      const title = document.createElement("span");
      title.className = "title";
      title.textContent = label;
      name.append(title);
      if (detail) {
        const sub = document.createElement("span");
        sub.className = "sub";
        sub.textContent = detail;
        name.append(sub);
      }
      b.append(name);
      if (score !== undefined) {
        const badge = document.createElement("span");
        badge.className = `score ${scoreBand(score)}`;
        badge.textContent = score === null ? "–" : String(score);
        badge.title = score === null ? "Not tested yet" : `Score ${score}/100`;
        b.append(badge);
      }
      b.addEventListener("click", (e) => {
        if (!e.isTrusted || busy) return;
        b.classList.add("pending");
        onPick();
      });
      rows.push(b);
    };
    if (!m.signedIn) {
      // Signed out: no proxies to offer, only a way to sign in.
      fab.title = "ProxyDeck: sign in";
      ipEl.textContent = "";
      row("Sign in to ProxyDeck", false, () => {
        void call({ type: "menuSignIn" });
        close();
      });
      rows[0]!.dataset.testid = "fab-signin";
      search.hidden = true;
      search.value = "";
      items.replaceChildren(...rows);
      applyFilter();
      return;
    }
    // The proxy in use sits at the very top, above "Off"; the rest follow by score.
    const used = (item: MenuState["items"][number], on: boolean) =>
      (item.owner ? `${item.owner} · ` : "") + (on ? (m.status === "connected" ? "In use now" : "Selected") : item.lastUsed ? `Used ${formatAgo(item.lastUsed)}` : "Not used yet");
    const proxyRow = (item: MenuState["items"][number]) => {
      const on = m.enabled && item.id === m.activeId;
      row(item.name, on, () => void act({ type: "menuConnect", id: item.id }), item.score, used(item, on));
    };
    const current = m.enabled ? m.items.find((i) => i.id === m.activeId) : undefined;
    if (current) proxyRow(current);
    for (const item of m.items) if (item !== current) proxyRow(item);
    search.hidden = m.items.length <= SEARCH_MIN;
    if (search.hidden) search.value = "";
    if (!m.items.length) {
      const empty = document.createElement("div");
      empty.className = "empty";
      empty.textContent = "No proxies yet. Add them in the web panel (Manage proxies).";
      items.replaceChildren(empty);
    } else {
      items.replaceChildren(...rows);
    }
    applyFilter();
  }

  function applyFilter(): void {
    const q = search.value.trim().toLowerCase();
    let shown = 0;
    items.querySelectorAll<HTMLButtonElement>(".item").forEach((b) => {
      // The proxy in use always stays visible.
      const fixed = b.classList.contains("sel");
      const match = fixed || !q || (b.dataset.name ?? "").includes(q);
      b.hidden = !match;
      if (match && !fixed) shown++;
    });
    noMatch.hidden = !q || shown > 0;
  }

  function setLoading(text: string | null): void {
    loading.hidden = text === null;
    if (text) loadingText.textContent = text;
    fab.classList.toggle("working", text !== null);
  }

  async function act(msg: PageMessage): Promise<void> {
    busy = true;
    menu.classList.add("busy");
    setLoading(msg.type === "menuOff" ? "Turning off…" : "Connecting and checking IP…");
    const m = await call(msg);
    busy = false;
    menu.classList.remove("busy");
    setLoading(null);
    if (m) render(m);
  }

  async function open(): Promise<void> {
    menu.hidden = false;
    host.style.zIndex = "2147483647";
    fitMenu();
    fab.setAttribute("aria-expanded", "true");
    if (!items.childElementCount) setLoading("Loading…");
    const m = await call({ type: "menu" });
    items.scrollTop = 0;
    menu.scrollTop = 0;
    setLoading(null);
    if (!m) return;
    render(m);
    if (!search.hidden) search.focus();
    else (items.querySelector(".sel") as HTMLButtonElement | null)?.focus();
  }

  function close(): void {
    menu.hidden = true;
    host.style.zIndex = "2147483646";
    fab.setAttribute("aria-expanded", "false");
  }

  // Drag to move along either edge; a short press is a click.
  let drag: { y: number; x: number; moved: boolean } | null = null;
  fab.addEventListener("pointerdown", (e) => {
    if (!e.isTrusted || e.button !== 0) return;
    drag = { y: e.clientY, x: e.clientX, moved: false };
    fab.setPointerCapture(e.pointerId);
  });
  fab.addEventListener("pointermove", (e) => {
    if (!drag) return;
    if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6) return;
    drag.moved = true;
    close();
    pos = {
      side: e.clientX < window.innerWidth / 2 ? "left" : "right",
      top: Math.min(95, Math.max(5, (e.clientY / window.innerHeight) * 100)),
    };
    place();
  });
  fab.addEventListener("pointerup", (e) => {
    if (!drag) return;
    const moved = drag.moved;
    drag = null;
    if (!e.isTrusted) return;
    if (moved) void call({ type: "menuMove", pos: { side: pos.side, top: Math.round(pos.top) } });
    else if (menu.hidden) void open();
    else close();
  });
  fab.addEventListener("keydown", (e) => {
    if (e.isTrusted && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      if (menu.hidden) void open();
      else close();
    }
  });
  root.addEventListener("keydown", (e) => {
    if ((e as KeyboardEvent).key === "Escape") {
      close();
      fab.focus();
    }
  });
  document.addEventListener("pointerdown", (e) => {
    if (!menu.hidden && !e.composedPath().includes(host)) close();
  }, true);
  toggle.addEventListener("change", (e) => {
    if (!e.isTrusted || busy || !last) return;
    if (!toggle.checked) return void act({ type: "menuOff" });
    const id = last.activeId ?? last.items[0]?.id;
    if (id) void act({ type: "menuConnect", id });
  });
  search.addEventListener("input", applyFilter);
  search.addEventListener("keydown", (e) => {
    // Enter picks the first visible proxy.
    if (e.isTrusted && e.key === "Enter") {
      const first = [...items.querySelectorAll<HTMLButtonElement>(".item")].find((b) => !b.hidden && !b.classList.contains("sel"));
      first?.click();
    }
  });
  window.addEventListener("proxydeck:remove", () => {
    host.remove();
    window.__proxydeckFab = false;
  });

  // Initial position and status.
  const refresh = () =>
    void call({ type: "menu" }).then((m) => {
      if (m && !busy) render(m);
    });
  refresh();
  // The status (connecting -> connected, IP checks) lives in session storage, which
  // pages can't watch: look again now and then while the tab is visible and on.
  setInterval(() => {
    if (document.visibilityState === "visible" && menu.hidden && last?.enabled && !busy) refresh();
  }, 15_000);
  // Same state in every tab: follow changes made in another tab, the popup or the
  // worker (on/off, chosen proxy, sign-in), and catch up when this tab comes back.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && ["enabled", "activeProfileId", "fabPos", "refreshToken", "apiBase"].some((k) => k in changes)) refresh();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") refresh();
  });
}

// The full app icon (static/brand/icon.svg), bundled as text at build time.
// Its gradient ids are prefixed so they can't clash inside other SVGs.
const ICON = ICON_SVG.replace(/id="([\w-]+)"/g, 'id="pdfab-$1"').replace(/url\(#([\w-]+)\)/g, "url(#pdfab-$1)");

/** Monochrome deck icon: two cards and a status light, drawn in the status colour. */
const DECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5.5" y="3" width="13" height="9" rx="2.2" fill="currentColor" opacity=".38" transform="rotate(-9 12 7.5)"/><rect x="3.5" y="8.5" width="17" height="12" rx="2.6" fill="currentColor"/><circle cx="8.2" cy="14.5" r="2" fill="#fff"/><rect x="11.5" y="13.4" width="6" height="2.2" rx="1.1" fill="#fff" opacity=".85"/></svg>';
const STATUS_TEXT: Record<string, string> = { ok: "Protected", warn: "Checking", bad: "Problem", off: "Not protected" };

const CSS = `
:host { all: initial; }
* { box-sizing: border-box; }
.menu, .menu *, .fab { font: 13px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; color: #111827; }

/* ---- the button: see-through pill; icon + border colour = status ---- */
.fab {
  --st: #6b7280; position: relative; display: inline-flex; align-items: center; gap: 7px; height: 40px; max-width: 200px;
  padding: 0 13px 0 6px; border: 2px solid color-mix(in srgb, var(--st) 90%, transparent); border-radius: 999px;
  cursor: pointer; touch-action: none; color: var(--st);
  background: rgba(255, 255, 255, .55); -webkit-backdrop-filter: blur(8px) saturate(1.4); backdrop-filter: blur(8px) saturate(1.4);
  box-shadow: 0 4px 14px rgba(16, 24, 40, .16); transition: background .15s, transform .15s, box-shadow .15s, border-color .2s, color .2s;
}
.fab:hover, .fab:focus-visible, .fab[aria-expanded="true"] { background: rgba(255, 255, 255, .9); transform: translateY(-1px); box-shadow: 0 8px 22px rgba(16, 24, 40, .22); }
.fab:focus-visible { outline: 2px solid var(--st); outline-offset: 3px; }
.fab.tone-ok { --st: #10b981; }
.fab.tone-warn { --st: #f59e0b; }
.fab.tone-bad { --st: #ef4444; }
.fab.is-off { --st: #6b7280; width: 40px; padding: 0; justify-content: center; }
.fab-icon { width: 26px; height: 26px; flex: none; display: grid; place-items: center; border-radius: 50%; background: color-mix(in srgb, var(--st) 16%, transparent); color: var(--st); }
.fab-icon svg { display: block; width: 18px; height: 18px; }
.fab.is-off .fab-icon { background: none; }
.fab .fab-label { font-weight: 650; font-size: 12.5px; color: #111827; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; max-width: 150px; }
.fab.is-off .fab-label { display: none; }
.fab.working .fab-icon { animation: rs-pulse 1s ease-in-out infinite; }

/* ---- the menu ---- */
.menu {
  position: absolute; right: 0; top: 48px; width: 272px; max-height: 360px; overflow: auto;
  background: #fff; border: 1px solid #dde2ec; border-radius: 16px; padding: 6px;
  box-shadow: 0 14px 36px rgba(16, 24, 40, .24);
}
.menu.left { right: auto; left: 0; }
.menu.up { top: auto; bottom: 48px; }
.menu.busy .items { opacity: .55; pointer-events: none; }
.head {
  border-radius: 12px; padding: 10px 12px 11px; margin-bottom: 6px; color: #fff;
  background: linear-gradient(150deg, #1f2937, #111827);
}
.head[data-state="ok"] { background: linear-gradient(140deg, #14B8A6, #3B4FD8); }
.head[data-state="warn"] { background: linear-gradient(140deg, #b45309, #92400e); }
.head[data-state="bad"] { background: linear-gradient(140deg, #b91c1c, #7f1d1d); }
.menu .head, .menu .head * { color: #fff; }
.head-top { display: flex; align-items: center; gap: 8px; }
.head-top strong { flex: 1; font-weight: 700; }
.brand svg { display: block; width: 20px; height: 20px; border-radius: 6px; }
.menu .head-status { margin-top: 8px; font-size: 10.5px; font-weight: 750; letter-spacing: .08em; text-transform: uppercase; opacity: .85; }
.menu .head-name { font-size: 15px; font-weight: 750; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.menu .head-name:empty { display: none; }
.menu .ip { display: inline-block; margin-top: 4px; padding: 1px 7px; border-radius: 6px; background: rgba(0, 0, 0, .22); font: 11.5px/1.5 ui-monospace, Menlo, monospace; }
.menu .ip:empty { display: none; }
/* on/off switch in the header */
.sw { position: relative; width: 36px; height: 20px; flex: none; cursor: pointer; }
.sw[hidden] { display: none; }
.sw input { position: absolute; opacity: 0; width: 0; height: 0; }
.sw span { position: absolute; inset: 0; border-radius: 20px; background: rgba(255, 255, 255, .3); transition: .15s; }
.sw span::before { content: ""; position: absolute; left: 3px; top: 3px; width: 14px; height: 14px; border-radius: 50%; background: #fff; transition: .15s; }
.sw input:checked + span { background: rgba(255, 255, 255, .55); }
.sw input:checked + span::before { transform: translateX(16px); }
.sw input:focus-visible + span { outline: 2px solid #fff; outline-offset: 2px; }
.sw input:disabled + span { opacity: .5; }
.menu .search {
  display: block; width: 100%; margin: 2px 0 6px; padding: 7px 10px; border-radius: 9px;
  border: 1px solid #dde2ec; background: #fff; outline: none;
}
.menu .search[hidden], .loading[hidden], .nomatch[hidden], .item[hidden] { display: none; }
.menu .search:focus { border-color: #0b7f78; box-shadow: 0 0 0 3px rgba(20, 184, 166, .15); }
.loading { display: flex; align-items: center; gap: 8px; padding: 8px; }
.menu .loading-text, .menu .nomatch { color: #5b6477; font-size: 12px; }
.nomatch { padding: 8px; }
.spin, .item.pending::after {
  width: 14px; height: 14px; border-radius: 50%; flex: none;
  border: 2px solid rgba(20, 184, 166, .25); border-top-color: #0b7f78; animation: rs-spin .8s linear infinite;
}
.item.pending::after { content: ""; margin-left: 6px; }
.items { display: grid; gap: 2px; }
.item {
  display: flex; align-items: center; gap: 9px; width: 100%; text-align: left; border: 1px solid transparent; background: none;
  padding: 7px 8px; border-radius: 10px; cursor: pointer; font: inherit; color: inherit;
}
.item .name { display: grid; min-width: 0; flex: 1; }
.item .title, .item .sub { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.menu .item .title { font-weight: 600; }
.menu .item .sub { font-size: 11px; color: #5b6477; font-weight: 400; }
.item::before { content: ""; width: 14px; height: 14px; border-radius: 50%; border: 2px solid #c9d0dd; flex: none; box-sizing: border-box; }
.item.sel { background: #e3f5f3; border-color: rgba(11, 127, 120, .3); }
.item.sel::before { border-color: #0b7f78; background: radial-gradient(circle, #0b7f78 0 3px, transparent 3.5px); }
.item:hover, .item:focus-visible { background: #f3f5f8; outline: none; }
.item.sel:hover { background: #d6f0ed; }
.menu .score { margin-left: auto; min-width: 30px; text-align: center; font-size: 11px; font-weight: 700;
  padding: 2px 7px; border-radius: 999px; background: #eef1f7; color: #5b6477; flex: none; }
.menu .score.good { background: #e4f6ea; color: #15803d; }
.menu .score.fair { background: #fdf1e2; color: #b45309; }
.menu .score.poor { background: #fdeaea; color: #dc2626; }
.menu .empty, .menu .err { padding: 8px; color: #5b6477; font-size: 12px; }
.menu .err { color: #dc2626; }
@keyframes rs-spin { to { transform: rotate(360deg); } }
@keyframes rs-pulse { 50% { opacity: .35; } }
@media (prefers-reduced-motion: reduce) { .fab, .fab-icon, .spin { animation: none !important; transition: none !important; } }
@media (prefers-color-scheme: dark) {
  .menu, .menu * { color: #e6eaf2; }
  .menu { background: #161b25; border-color: #2a3242; }
  .fab { background: rgba(22, 27, 37, .55); box-shadow: 0 4px 14px rgba(0, 0, 0, .35); }
  .fab:hover, .fab:focus-visible, .fab[aria-expanded="true"] { background: rgba(22, 27, 37, .9); }
  .fab .fab-label { color: #e6eaf2; }
  .fab.is-off { --st: #98a2b5; }
  .menu .search { background: #0d1117; border-color: #2a3242; }
  .item::before { border-color: #3a4459; }
  .item.sel { background: #10302d; border-color: rgba(45, 212, 191, .3); }
  .item.sel::before { border-color: #2dd4bf; background: radial-gradient(circle, #2dd4bf 0 3px, transparent 3.5px); }
  .item:hover, .item:focus-visible { background: #1d2330; }
  .item.sel:hover { background: #12403b; }
  .menu .item .sub, .menu .empty, .menu .loading-text, .menu .nomatch { color: #98a2b5; }
  .menu .score { background: #1d2330; color: #98a2b5; }
  .menu .score.good { background: #10291a; color: #4ade80; }
  .menu .score.fair { background: #2f2410; color: #fbbf24; }
  .menu .score.poor { background: #33171a; color: #f87171; }
}`;

// Start last: mount() uses ICON and CSS above, which must be defined first.
if (!window.__proxydeckFab && window.top === window) {
  window.__proxydeckFab = true;
  mount();
}
