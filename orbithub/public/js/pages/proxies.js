// ProxyDeck proxies.
import { get, post, put, del, qs } from "../api.js";
import { el, table, scrollTable, skeletonTiles, skeletonDetail, drawer, confirmDialog, toast, toastError, field, input, select, formValues, fmtTime, badge, ago } from "../ui.js";
import { scoreOf, scoreBand, SCORE_WINDOW, reputationLabel } from "../proxyScore.js";
import { state, ownerParam, ownerSelect, pageHead, showOwner, ownerField, ownerCell, defaultOwnerId, isAdmin, userPicker } from "../state.js";
import { parseProxyList } from "../proxyParse.js";

const SCHEMES = [
  { value: "http", text: "HTTP" },
  { value: "https", text: "HTTPS" },
  { value: "socks4", text: "SOCKS4" },
  { value: "socks5", text: "SOCKS5" },
];

function passwordField(value) {
  const inp = input("password", value, { type: "password", autocomplete: "new-password", testid: "proxy-password" });
  const btn = el("button", { type: "button", class: "btn small", "aria-label": "Show password", testid: "proxy-password-toggle" }, "Show");
  btn.addEventListener("click", () => {
    const show = inp.type === "password";
    inp.type = show ? "text" : "password";
    btn.textContent = show ? "Hide" : "Show";
    btn.setAttribute("aria-label", show ? "Hide password" : "Show password");
  });
  return el("div", { class: "row" }, inp, btn);
}

function openEditor(p, onDone) {
  const x = p || { scheme: "http", sessionStart: 1, sessionEnd: 1000 };
  const sharePick = isAdmin() ? userPicker((x.sharedWith || []).map((u) => u.id), { exclude: x.ownerId, testid: "proxy-share-picker" }) : null;
  const body = el(
    "div",
    { class: "form-grid" },
    ownerField(p && p.ownerId, "proxy"),
    field("Name", input("name", x.name, { placeholder: "Defaults to host:port", testid: "proxy-name" }), { wide: true }),
    field("Type", select("scheme", SCHEMES, x.scheme || "http", { testid: "proxy-scheme" })),
    field("Host *", input("host", x.host, { required: true, autocapitalize: "none", spellcheck: "false", testid: "proxy-host" })),
    field("Port *", input("port", x.port, { type: "number", min: 1, max: 65535, required: true, testid: "proxy-port" })),
    field("Username", input("usernameTemplate", x.usernameTemplate, { autocapitalize: "none", spellcheck: "false", testid: "proxy-username" }), {
      wide: true,
      hint: "Plain username or a template with {session}, {country}, {city}.",
    }),
    el("label", { class: "wide" }, "Password", passwordField(x.password)),
    field("Country", input("country", x.country, { placeholder: "e.g. de", testid: "proxy-country" })),
    field("City", input("city", x.city, { testid: "proxy-city" })),
    field("Session from", input("sessionStart", x.sessionStart ?? 1, { type: "number", min: 0, testid: "proxy-sessionStart" })),
    field("Session to", input("sessionEnd", x.sessionEnd ?? 1000, { type: "number", min: 0, testid: "proxy-sessionEnd" })),
    sharePick ? el("div", { class: "wide" }, el("label", null, "Shared with"), el("div", { class: "hint" }, "These users also get this proxy (panel and extension). Change it once and they all get the change."), sharePick) : null,
  );
  drawer({
    title: p ? "Edit proxy" : "Add proxy",
    body,
    testid: "proxy-drawer",
    async onSave(form) {
      const v = formValues(form);
      const data = {
        name: v.name.trim() || `${v.host.trim()}:${v.port}`,
        scheme: v.scheme,
        host: v.host.trim(),
        port: Number(v.port),
        usernameTemplate: v.usernameTemplate.trim(),
        password: v.password,
        country: v.country.trim(),
        city: v.city.trim(),
        sessionStart: Number(v.sessionStart) || 0,
        sessionEnd: Number(v.sessionEnd) || 0,
        ...(v.ownerId ? { ownerId: v.ownerId } : {}),
        ...(sharePick ? { shareWith: sharePick.value().filter((id) => id !== (v.ownerId || x.ownerId)) } : {}),
      };
      if (!data.host || !(data.port >= 1 && data.port <= 65535)) {
        const err = new Error("Host and a port between 1 and 65535 are required.");
        err.body = { fields: { ...(data.host ? {} : { host: "Required" }), ...(data.port >= 1 && data.port <= 65535 ? {} : { port: "1–65535" }) } };
        throw err;
      }
      if (p) await put("/proxydeck/proxies/" + encodeURIComponent(p.id), data);
      else await post("/proxydeck/proxies", data);
      toast(p ? "Proxy saved." : "Proxy added.", "ok");
      onDone();
    },
  });
}

const ON_EXISTING = [
  { value: "skip", text: "Skip it (keep the one I have)" },
  { value: "update", text: "Update its login and details (keeps name, score and history)" },
  { value: "copy", text: "Add it again as a copy" },
];
const ACTION_BADGE = { add: ["New", "ok"], update: ["Update", "info"], skip: ["Skip", ""] };

function openBulk(onDone) {
  const area = el("textarea", { name: "list", rows: 10, class: "code", spellcheck: "false", testid: "proxy-bulk-text", placeholder: "1.2.3.4:8080:user:pass\nsocks5://user:pass@host:1080" });
  area.style.minHeight = "11rem";
  const scheme = select("scheme", SCHEMES, "http", { testid: "proxy-bulk-scheme" });
  const onExisting = select("onExisting", ON_EXISTING, "skip", { testid: "proxy-bulk-existing" });
  const namePattern = input("namePattern", "", { placeholder: "e.g. Spain {n}", testid: "proxy-bulk-name", autocomplete: "off" });
  const summary = el("div", { class: "bulk-summary", testid: "proxy-bulk-preview" });
  const bulkShare = userPicker([], { testid: "proxy-bulk-share" });
  const list = el("div", { class: "bulk-preview" });
  let seq = 0;
  let timer = 0;
  const ownerValue = () => {
    const sel = document.querySelector('[data-testid=proxy-bulk-drawer] select[name=ownerId]');
    return isAdmin() ? { ownerId: sel ? sel.value : defaultOwnerId() } : {};
  };
  const body = () => {
    const { items } = parseProxyList(area.value, scheme.value);
    return { items, onExisting: onExisting.value, namePattern: namePattern.value.trim(), shareWith: bulkShare.value(), ...ownerValue() };
  };

  // Ask the server what will happen (it knows which proxies already exist).
  async function refresh() {
    const my = ++seq;
    const { items, errors } = parseProxyList(area.value, scheme.value);
    const bad = errors.length ? el("span", { class: "hint" }, `${errors.length} line${errors.length === 1 ? "" : "s"} can't be read: ` + errors.slice(0, 3).map((e) => `line ${e.line} (${e.message})`).join("; ")) : null;
    if (!items.length) {
      summary.replaceChildren(el("span", { class: "hint" }, "Paste proxies to see what will be added."), bad || "");
      list.replaceChildren();
      return;
    }
    if (items.length > 1000) { summary.replaceChildren(el("span", { class: "form-error" }, "At most 1000 proxies at once.")); return; }
    summary.replaceChildren(el("span", { class: "hint" }, "Checking…"));
    try {
      const r = await post("/proxydeck/proxies/bulk/preview", body());
      if (my !== seq) return;
      const c = r.counts || {};
      summary.replaceChildren(
        badge(`${c.add || 0} new`, "ok"), " ",
        c.update ? badge(`${c.update} to update`, "info") : "", " ",
        c.skip ? badge(`${c.skip} skipped`) : "", " ",
        bad || "",
      );
      const exists = (r.items || []).filter((i) => i.reason !== "new").length;
      list.replaceChildren(
        exists ? el("p", { class: "hint" }, `${exists} already in this account (same server, port and username)${(r.items || []).some((i) => i.reason === "repeat") ? " or repeated in the list" : ""}.`) : "",
        el("div", { class: "table-wrap" }, el("table", null,
          el("thead", null, el("tr", null, ["", "Name", "Server", "Username"].map((h) => el("th", null, h)))),
          el("tbody", null, (r.items || []).slice(0, 200).map((i) => el("tr", { class: "bulk-" + i.action },
            el("td", null, badge(...ACTION_BADGE[i.action]), i.reason === "exists" ? el("div", { class: "hint" }, "exists") : i.reason === "repeat" ? el("div", { class: "hint" }, "repeated") : null),
            el("td", null, el("strong", null, i.name || "—")),
            el("td", { class: "mono" }, `${i.host}:${i.port}`),
            el("td", { class: "mono" }, i.usernameTemplate || "—")))))),
        (r.items || []).length > 200 ? el("p", { class: "hint" }, `…and ${(r.items || []).length - 200} more.`) : "",
      );
    } catch (e) {
      if (my === seq) summary.replaceChildren(el("span", { class: "form-error" }, e.message || "Could not check the list."));
    }
  }
  const later = () => { clearTimeout(timer); timer = setTimeout(refresh, 300); };
  for (const n of [area, namePattern]) n.addEventListener("input", later);
  for (const n of [scheme, onExisting]) n.addEventListener("change", refresh);

  const owner = ownerField(null, "proxies");
  if (owner) owner.addEventListener("change", refresh);
  drawer({
    title: "Bulk add proxies",
    saveLabel: "Import",
    wide: true,
    testid: "proxy-bulk-drawer",
    body: el(
      "div",
      { class: "stack wide-stack" },
      el("p", { class: "hint" }, "One proxy per line: host:port, host:port:user:pass, user:pass@host:port or scheme://user:pass@host:port. Lines starting with # are skipped."),
      owner,
      field("Proxies", area),
      el("div", { class: "form-grid" },
        field("Name as", namePattern, { hint: "{n} becomes 1, 2, 3… after the highest number already used. Empty: the username." }),
        field("If a proxy already exists", onExisting),
        field("Type for lines without a scheme", scheme)),
      el("details", { class: "bulk-share" }, el("summary", null, "Also share with other users (optional)"), el("p", { class: "hint" }, "Every imported proxy also goes to these users."), bulkShare),
      el("div", { class: "bulk-head" }, el("strong", null, "Preview"), summary),
      list,
    ),
    async onSave() {
      const b = body();
      if (!b.items.length) throw new Error("Paste at least one proxy.");
      if (b.items.length > 1000) throw new Error("At most 1000 proxies at once.");
      const r = await post("/proxydeck/proxies/bulk", b);
      const parts = [`${r.added || 0} added`, r.updated ? `${r.updated} updated` : "", r.skipped ? `${r.skipped} skipped` : ""].filter(Boolean);
      toast(parts.join(", ") + ".", "ok");
      onDone();
    },
  });
  refresh();
}

/** Admins: share (or stop sharing) proxies with users. */
function openShare(ids, onDone, one = null) {
  const pick = userPicker(one ? (one.sharedWith || []).map((u) => u.id) : [], { exclude: one ? one.ownerId : null, testid: "share-picker" });
  const mode = select("mode", one ? [{ value: "set", text: "These users have it (replace the list)" }] : [
    { value: "share", text: "Give these proxies to the users below" },
    { value: "unshare", text: "Take these proxies away from the users below" },
  ], one ? "set" : "share", { testid: "share-mode" });
  drawer({
    title: one ? `Share · ${one.name}` : `Share ${ids.length} prox${ids.length === 1 ? "y" : "ies"}`,
    saveLabel: "Save sharing",
    testid: "share-drawer",
    body: el("div", { class: "stack wide-stack" },
      el("p", { class: "hint" }, "Shared users see the proxy in the panel and in ProxyDeck and can use and check it. Only admins can change it. The owner always keeps it."),
      field("What to do", mode),
      pick),
    async onSave() {
      const userIds = pick.value();
      if (one) {
        await put(`/proxydeck/proxies/${encodeURIComponent(one.id)}/shares`, { userIds });
        toast(userIds.length ? `Shared with ${userIds.length} user${userIds.length === 1 ? "" : "s"}.` : "Not shared any more.", "ok");
      } else {
        if (!userIds.length) throw new Error("Pick at least one user.");
        const r = await post("/proxydeck/proxies/shares", { ids, userIds, action: mode.value });
        toast(`${mode.value === "share" ? "Shared" : "Unshared"}: ${r.changed} change${r.changed === 1 ? "" : "s"}.`, "ok");
      }
      onDone();
    },
  });
}

/** IP reputation (proxycheck.io, if switched on in Settings) as a small badge. */
function repBadge(rep) {
  const r = reputationLabel(rep);
  if (!r) return null;
  // Short in the list (the risk, or the first flag); everything in the tooltip.
  const b = badge(r.text.split(" · ")[0], r.tone);
  b.title = r.title;
  b.dataset.testid = "rep-badge";
  return el("div", null, b);
}

const BAND = { good: ["Good", "ok"], fair: ["Fair", "warn"], poor: ["Poor", "bad"], none: ["Not checked", ""] };
const pct = (x) => Math.round(x * 100) + "%";

function scoreBadge(sc) {
  const band = scoreBand(sc.value);
  if (band === "none") return badge("Not checked");
  return badge(`${sc.value} · ${BAND[band][0]}`, BAND[band][1]);
}

const ICONS = {
  check: '<path d="M20 12a8 8 0 1 1-2.34-5.66" /><path d="M20 4v5h-5" />',
  history: '<circle cx="12" cy="12" r="8" /><path d="M12 8v4l3 2" />',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16v4z" /><path d="M13.5 6.5l4 4" />',
  delete: '<path d="M5 7h14" /><path d="M10 11v6M14 11v6" /><path d="M7 7l1 12h8l1-12" /><path d="M9 7V4h6v3" />',
};
/** Small round icon button (label shown as tooltip and read by screen readers). */
function iconBtn(icon, label, testid, onclick, tone = "") {
  const b = el("button", { type: "button", class: "icon-btn sm" + (tone ? " " + tone : ""), title: label, "aria-label": label, testid, onclick });
  const svg = document.createElement("span");
  svg.className = "ico";
  // Static markup from ICONS above (no user data).
  svg.innerHTML = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[icon]}</svg>`;
  b.append(svg);
  return b;
}

/** Name, login and server in two lines. A name that only repeats host:port gives way to the username. */
function proxyIdentity(r) {
  const server = `${r.host}:${r.port}`;
  const plainName = !r.name || r.name === server || r.name === r.host;
  const title = plainName && r.usernameTemplate ? r.usernameTemplate : r.name || server;
  const place = [r.country, r.city].filter(Boolean).join(" · ").toUpperCase();
  const login = !plainName && r.usernameTemplate ? r.usernameTemplate : "";
  const details = [server, place, login].filter(Boolean).join("  ·  ");
  const sharedN = (r.sharedWith || []).length;
  const me = state.user && state.user.id;
  // Admin: "Shared ×2". A user looking at someone else's proxy: "Shared by boss".
  const shareChip = me && r.ownerId !== me && !isAdmin()
    ? el("span", { class: "chip soft", title: `Shared with you by ${r.ownerName || "the admin"}` }, "Shared")
    : sharedN ? el("span", { class: "chip share", title: "Shared with: " + r.sharedWith.map((u) => u.username).join(", ") }, `Shared ×${sharedN}`) : null;
  return el("div", { class: "ident" },
    el("div", { class: "ident-title" }, el("span", { class: "chip" }, String(r.scheme || "http").toUpperCase()), el("strong", { title }, title), shareChip),
    el("div", { class: "ident-sub mono", title: details }, details));
}

/** Score as a small coloured ring with the number inside (band in the tooltip). */
function scoreRing(sc) {
  const band = scoreBand(sc.value);
  // Over 24 h old: greyed out, the number may no longer be true.
  const title = band === "none" ? "Not checked yet"
    : sc.stale ? `Not checked recently (last check ${ago(sc.lastChecked)}). Use Check now.`
    : `Score now ${sc.value}/100 · ${BAND[band][0]} · exit IP ${sc.lastIp || "?"}, checked ${ago(sc.lastChecked)}`;
  const ring = el("div", { class: "ring " + (band === "none" ? "none" : BAND[band][1]) + (sc.stale ? " stale" : ""), title },
    el("b", null, band === "none" ? "–" : String(sc.value)));
  ring.style.setProperty("--p", band === "none" ? 0 : sc.value);
  return ring;
}

/** Bars for the recent checks: height = speed, colour = result (newest on the right). */
function sparkline(results) {
  const bars = el("span", { class: "spark", "aria-hidden": "true" });
  for (const r of results.slice(-SCORE_WINDOW)) {
    const b = el("span", { class: "spark-bar " + (r.ok ? "ok" : "bad") });
    const h = r.ok && typeof r.ms === "number" ? Math.max(20, Math.min(100, 100 - (r.ms / 3000) * 80)) : 100;
    b.style.height = h + "%"; // CSSOM, allowed by the panel's CSP
    b.title = `${fmtTime(r.t)} · ${r.ok ? (r.ms ?? "?") + " ms" : "failed" + (r.error ? ": " + r.error : "")}`;
    bars.append(b);
  }
  return bars;
}

const FILTERS = [
  ["", "All"],
  ["good", "Good (80+)"],
  ["fair", "Fair (50–79)"],
  ["poor", "Poor (<50)"],
  ["failing", "Latest check failed"],
  ["stale", "Not checked in 24 h"],
  ["none", "Not checked"],
  ["enabled", "On (sent to ProxyDeck)"],
  ["disabled", "Off (hidden from ProxyDeck)"],
];
const SORTS = [
  ["score", "Best score"],
  ["speed", "Fastest"],
  ["recent", "Recently checked"],
  ["name", "Name"],
];

const PAGE = 50;

export default async function proxiesPage() {
  const root = el("div");
  const search = el("input", { type: "search", placeholder: "Search name, host, username, IP…", "aria-label": "Search proxies", testid: "proxies-search" });
  const filter = el("select", { "aria-label": "Show", testid: "proxies-filter" }, FILTERS.map(([v, t]) => el("option", { value: v }, t)));
  const sortSel = el("select", { "aria-label": "Sort by", testid: "proxies-sort" }, SORTS.map(([v, t]) => el("option", { value: v }, "Sort: " + t)));
  const summary = el("div", { class: "grid summary-grid", testid: "proxies-summary" });
  const countLine = el("p", { class: "hint list-foot", testid: "proxies-count" });
  const countTop = el("span", { class: "hint", testid: "proxies-count-top" });
  const listBox = el("div");

  /** Tiles: always the whole list (server summary), whatever the search or filter. */
  function renderSummary(m) {
    const tile = (n, label, note, testid, kind) => el("div", { class: "card stat" + (kind ? " " + kind : ""), testid }, el("b", null, n), el("span", null, label), el("small", null, note || " "));
    summary.textContent = "";
    summary.append(
      tile(String(m.total), "Proxies", m.disabled ? `${m.disabled} switched off` : "all switched on", "sum-total", ""),
      tile(String(m.checked), "Checked", [m.neverChecked ? `${m.neverChecked} not checked yet` : "", m.stale ? `${m.stale} not in 24 h` : ""].filter(Boolean).join(" · ") || "all checked recently", "sum-checked"),
      tile(String(m.good), "Healthy", "score 80 or more", "sum-good", m.good ? "good" : ""),
      tile(String(m.failing), "Failing", "latest check failed", "sum-failing", m.failing ? "bad" : ""),
      tile(m.successRatio === null ? "—" : pct(m.successRatio), "Success rate", m.lastChecked ? "last check " + ago(m.lastChecked) : "no checks yet", "sum-success"),
      tile(m.medianMs === null ? "—" : m.medianMs + " ms", "Response time", "median, OK checks", "sum-speed"),
    );
  }

  // ---------- selection + bulk actions ----------
  const selected = new Set();
  let loadedRows = [];
  let total = 0;
  const bar = el("div", { class: "bulkbar", testid: "proxies-bulkbar", hidden: true });
  const barText = el("strong", { testid: "proxies-selected" });
  const selectAllMatching = el("button", { type: "button", class: "btn link", testid: "proxies-select-all", onclick: async () => {
    const r = await get("/proxydeck/proxies" + qs({ owner: ownerParam(), q: search.value.trim(), filter: filter.value, sort: sortSel.value, limit: 1, ids: "1" }));
    (r.ids || []).forEach((id) => selected.add(id));
    syncChecks();
  } });
  const progress = el("span", { class: "hint", testid: "proxies-progress" });
  const selectAllSlot = el("div", { class: "select-all-slot" });
  const syncChecks = () => {
    for (const cb of listBox.querySelectorAll("input[data-proxy-id]")) cb.checked = selected.has(cb.dataset.proxyId);
    const head = selectAllSlot.querySelector("input[data-select-page]");
    if (head) {
      const onPage = loadedRows.filter((r) => selected.has(r.id)).length;
      head.checked = loadedRows.length > 0 && onPage === loadedRows.length;
      head.indeterminate = onPage > 0 && onPage < loadedRows.length;
    }
    bar.hidden = selected.size === 0;
    barText.textContent = `${selected.size} selected`;
    selectAllMatching.hidden = selected.size >= total;
    selectAllMatching.textContent = `Select all ${total}`;
  };
  async function act(action) {
    const ids = [...selected];
    if (action === "delete" && !(await confirmDialog(`Delete ${ids.length} prox${ids.length === 1 ? "y" : "ies"}? Their check history is deleted too.`))) return;
    const r = await post("/proxydeck/proxies/actions", { ids, action });
    toast(`${action === "delete" ? "Deleted" : action === "enable" ? "Switched on" : "Switched off"} ${r.changed} prox${r.changed === 1 ? "y" : "ies"}.`, "ok");
    if (action === "delete") selected.clear();
    load(true);
  }
  /** Checks from the server, 10 at a time, with progress. */
  async function checkNow(ids) {
    let ok = 0, failed = 0;
    for (let i = 0; i < ids.length; i += 10) {
      progress.textContent = `Checking ${Math.min(i + 10, ids.length)} of ${ids.length}…`;
      const r = await post("/proxydeck/proxies/server-check", { ids: ids.slice(i, i + 10) });
      for (const x of r.results || []) x.ok ? ok++ : failed++;
    }
    progress.textContent = "";
    toast(`Checked ${ok + failed}: ${ok} working, ${failed} failed.`, failed && !ok ? "error" : "ok");
    load(true);
  }
  bar.append(
    barText, selectAllMatching,
    el("span", { class: "spacer" }), progress,
    el("button", { type: "button", class: "btn", testid: "bulk-check", onclick: () => checkNow([...selected]) }, "Check now"),
    ...(isAdmin() ? [
      el("button", { type: "button", class: "btn", testid: "bulk-share", onclick: () => openShare([...selected], () => load(true)) }, "Share…"),
      el("button", { type: "button", class: "btn", testid: "bulk-enable", onclick: () => act("enable") }, "Turn on"),
      el("button", { type: "button", class: "btn", testid: "bulk-disable", onclick: () => act("disable") }, "Turn off"),
      el("button", { type: "button", class: "btn danger", testid: "bulk-delete", onclick: () => act("delete") }, "Delete"),
    ] : []),
    el("button", { type: "button", class: "btn link", testid: "bulk-clear", onclick: () => { selected.clear(); syncChecks(); } }, "Clear"),
  );



  const columns = () => {
    const head = el("input", { type: "checkbox", "aria-label": "Select the loaded proxies", dataset: { selectPage: "1" }, testid: "proxies-select-page" });
    head.addEventListener("change", () => {
      for (const r of loadedRows) head.checked ? selected.add(r.id) : selected.delete(r.id);
      syncChecks();
    });
    // The list has no header row: "Select all" sits in the bar above the list.
    selectAllSlot.replaceChildren(el("label", { class: "check select-all" }, head, "Select all"));
    const cols = [
      {
        label: "",
        class: "pick",
        render: (r) => {
          const cb = el("input", { type: "checkbox", "aria-label": "Select " + r.name, dataset: { proxyId: r.id }, testid: "row-select" });
          cb.checked = selected.has(r.id);
          cb.addEventListener("change", () => { cb.checked ? selected.add(r.id) : selected.delete(r.id); syncChecks(); });
          return cb;
        },
      },
      {
        label: "Status",
        class: "c-status nowrap",
        render: (r) => !isAdmin() ? badge(r.enabled ? "On" : "Off", r.enabled ? "ok" : "") : el("button", {
          type: "button",
          class: "switch-btn" + (r.enabled ? " on" : ""),
          role: "switch",
          "aria-checked": String(!!r.enabled),
          title: r.enabled ? "On: sent to ProxyDeck. Click to switch off." : "Off: hidden from ProxyDeck. Click to switch on.",
          testid: "row-toggle",
          dataset: r.enabled ? {} : { off: "1" },
          onclick: async () => {
            await post("/proxydeck/proxies/actions", { ids: [r.id], action: r.enabled ? "disable" : "enable" });
            toast(`${r.name} switched ${r.enabled ? "off" : "on"}.`, "ok");
            load(true);
          },
        }, el("span", { class: "knob" }), r.enabled ? "On" : "Off"),
      },
      { label: "Proxy", class: "c-proxy", render: (r) => proxyIdentity(r) },
      { label: "Score", class: "c-score", render: (r) => scoreRing(r.score) },
      {
        label: "Last check",
        class: "c-last",
        render: ({ score: sc, reputation }) => {
          if (!sc.samples) return badge("Not checked");
          // Status + age, then the error (failed) or the exit IP (working).
          const second = !sc.lastOk && sc.lastError
            ? el("div", { class: "hint ellipsis", title: sc.lastError }, sc.lastError)
            : sc.lastIp ? el("div", { class: "mono ip-chip", title: "Exit IP of the last working check" }, sc.lastIp) : null;
          return el("div", { class: "last" }, el("div", { class: "last-top" }, sc.lastOk ? badge(sc.lastMs !== null ? `OK · ${sc.lastMs} ms` : "OK", "ok") : badge("Failed", "bad"), el("span", { class: "hint", title: fmtTime(sc.lastChecked) }, ago(sc.lastChecked))), second, repBadge(reputation), sc.stale ? el("div", { class: "hint", testid: "row-stale" }, "Not checked recently") : null);
        },
      },
    ];
    cols.push({
      label: "",
      class: "actions",
      render: (r) =>
        el(
          "span",
          { class: "icon-actions" },
          iconBtn("check", "Check this proxy from the server now", "row-check", () => checkNow([r.id])),
          iconBtn("history", "Details and check history", "row-history", () => selectProxy(r)),
          isAdmin() ? iconBtn("edit", "Edit", "row-edit", () => openEditor(r, load)) : null,
          !isAdmin() ? null : iconBtn("delete", "Delete", "row-delete", async () => {
            if (!(await confirmDialog(`Delete the proxy "${r.name}"?`))) return;
            try {
              await del("/proxydeck/proxies/" + encodeURIComponent(r.id));
              toast("Proxy deleted.", "ok");
              load();
            } catch (e) { toastError(e); }
          }, "danger"),
        ),
    });
    return cols;
  };

  /** keepSelection: after an action on the selection; any new search / filter / sort starts empty. */
  function load(keepSelection = false) {
    if (keepSelection !== true) selected.clear();
    listBox.textContent = "";
    if (!summary.childElementCount) summary.append(...skeletonTiles(6));
    countLine.textContent = "";
    const term = search.value.trim();
    const list = scrollTable(columns(), {
      testid: "proxies-table",
      empty: term || filter.value ? "No proxy matches the search or filter." : "No proxies yet. Add one or paste a list.",
      fetchPage: async (offset = 0) => {
        const r = await get("/proxydeck/proxies" + qs({ owner: ownerParam(), q: term, filter: filter.value, sort: sortSel.value, limit: PAGE, offset }));
        if (offset === 0) { renderSummary(r.summary); loadedRows = []; }
        loadedRows.push(...(r.items || []));
        total = r.total;
        queueMicrotask(syncChecks);
        return { items: r.items || [], next: r.nextOffset, total: r.total };
      },
      onPage: ({ loaded, total }) => {
        countTop.textContent = total === undefined ? `${loaded} proxies` : `${total} prox${total === 1 ? "y" : "ies"}${term || filter.value ? " match" : ""}`;
        countLine.textContent = `Showing ${loaded} of ${total}${total !== undefined && (term || filter.value) ? " matching" : ""} proxies. Scores come from checks in ProxyDeck (Test / Test all, and while a proxy is in use) and from Check now here, which tests from the server. Switched-off proxies are hidden from ProxyDeck.`;
      },
    });
    list.classList.add("proxy-list");
    listBox.append(list);
  }

  // ---------- details panel (right) ----------
  let selectedId = null;
  let detailSeq = 0;
  const markSelected = () => {
    listBox.querySelectorAll("tr[data-testid=row]").forEach((tr) => {
      const cb = tr.querySelector("[data-proxy-id]");
      tr.classList.toggle("selected", !!cb && cb.dataset.proxyId === selectedId);
    });
  };
  new MutationObserver(markSelected).observe(listBox, { childList: true, subtree: true });
  // Click anywhere on a row (except its controls) to open its details.
  listBox.addEventListener("click", (e) => {
    const tr = e.target.closest("tr[data-testid=row]");
    if (!tr || e.target.closest("button, input, a, label")) return;
    const cb = tr.querySelector("[data-proxy-id]");
    const r = cb && loadedRows.find((x) => x.id === cb.dataset.proxyId);
    if (r) selectProxy(r);
  });

  async function selectProxy(r) {
    selectedId = r.id;
    markSelected();
    split.classList.add("has-detail");
    const my = ++detailSeq;
    detail.classList.add("open");
    detail.replaceChildren(skeletonDetail());
    try {
      const c = await get("/proxydeck/checks" + qs({ owner: ownerParam(), proxyId: r.id }));
      if (my !== detailSeq) return;
      renderDetail(r, (c.stats && c.stats[r.id] && c.stats[r.id].results) || [], c.ipInfo || {});
    } catch (e) {
      if (my === detailSeq) detail.replaceChildren(el("p", { class: "form-error" }, e.message || "Could not load the details."));
    }
  }

  function closeDetail() {
    selectedId = null;
    split.classList.remove("has-detail");
    detail.classList.remove("open");
    detail.replaceChildren(detailEmpty());
    markSelected();
  }

  function renderDetail(r, results, ipInfo = {}) {
    const sc = scoreOf(results, Date.now());
    const rep = reputationLabel((sc.lastIp && ipInfo[sc.lastIp]) || r.reputation);
    const band = scoreBand(sc.value);
    const server = `${r.host}:${r.port}`;
    const ident = proxyIdentity(r);
    const title = ident.querySelector("strong").textContent;
    const ips = [...new Set(results.filter((x) => x.ip).map((x) => x.ip).reverse())];
    const stat = (label, value) => el("div", { class: "d-stat" }, el("span", { class: "hint" }, label), el("b", null, value));
    const row = (k, v) => (v ? el("div", { class: "d-row" }, el("span", { class: "hint" }, k), el("span", { class: "mono" }, v)) : null);
    // replaceChildren() would print null as text: drop the parts that don't apply.
    detail.replaceChildren(...[
      el("div", { class: "d-head" },
        el("div", { class: "d-title" },
          el("span", { class: "chip" }, String(r.scheme || "http").toUpperCase()),
          el("h2", { testid: "detail-title" }, title)),
        el("button", { type: "button", class: "icon-btn sm", "aria-label": "Close details", title: "Close", testid: "detail-close", onclick: closeDetail }, "✕")),
      el("div", { class: "mono hint d-server" }, server),
      el("div", { class: "d-score" },
        scoreRing(sc),
        el("div", null,
          el("strong", { testid: "detail-score" }, band === "none" ? "Not checked yet" : sc.stale ? `Not checked recently · ${sc.value}/100` : `${BAND[band][0]} · ${sc.value}/100`),
          sc.lastChecked ? el("div", { class: "now-line", testid: "detail-now", title: "The latest check alone: how the proxy does right now" },
            el("span", { class: "hint" }, "Now "),
            sc.lastOk ? badge(sc.lastMs !== null ? `Working · ${sc.lastMs} ms` : "Working", "ok") : badge("Failed", "bad"),
            el("span", { class: "hint" }, ` ${ago(sc.lastChecked)}` + (sc.stale ? " — press Check now" : ""))) : null,
          el("div", { class: "hint" }, r.enabled ? "On: sent to ProxyDeck" : "Off: hidden from ProxyDeck"))),
      el("div", { class: "d-stats" },
        stat("This IP, last 24 h", sc.samples ? `${pct(sc.reliability)} (${sc.okCount}/${sc.samples})` : "—"),
        stat("Reliability (7 days)", sc.week.total ? `${pct(sc.week.ok / sc.week.total)} (${sc.week.ok}/${sc.week.total})` : "—"),
        stat("Median speed", sc.medianMs === null ? "—" : sc.medianMs + " ms"),
        stat("Exit IP", sc.lastIp ? sc.lastIp + (sc.ipSince ? ` · since ${ago(sc.ipSince)}` : "") : "—"),
        rep ? el("div", { class: "d-stat", title: rep.title, testid: "detail-reputation" }, el("span", { class: "hint" }, "IP reputation"), badge(rep.text, rep.tone)) : null),
      el("p", { class: "hint" }, "Score now: only the current exit IP's checks from the 24 h before the latest check (old IPs of a rotating proxy don't count; a check 6 h older counts half). 70 points for how often it works, 30 for speed, minus 15 if the latest check failed. Reliability (7 days) counts every check of every IP."),
      results.length ? el("div", { class: "d-spark" }, sparkline(results)) : null,
      el("div", { class: "d-actions" },
        el("button", { type: "button", class: "btn small primary", testid: "detail-check", onclick: async () => { await checkNow([r.id]); selectProxy(loadedRows.find((x) => x.id === r.id) || r); } }, "Check now"),
        isAdmin() ? el("button", { type: "button", class: "btn small", testid: "detail-edit", onclick: () => openEditor(r, load) }, "Edit") : null,
        isAdmin() ? el("button", { type: "button", class: "btn small", testid: "detail-share", onclick: () => openShare([r.id], () => load(true), r) }, "Share…") : null,
        !isAdmin() ? null : el("button", { type: "button", class: "btn small danger", testid: "detail-delete", onclick: async () => {
          if (!(await confirmDialog(`Delete the proxy "${title}"?`))) return;
          try { await del("/proxydeck/proxies/" + encodeURIComponent(r.id)); toast("Proxy deleted.", "ok"); closeDetail(); load(); } catch (e) { toastError(e); }
        } }, "Delete")),
      el("h3", null, "Login"),
      el("div", { class: "d-rows" },
        row("Username", r.usernameTemplate),
        row("Sessions", r.usernameTemplate && r.usernameTemplate.includes("{session}") ? `${r.sessionStart}–${r.sessionEnd}` : ""),
        row("Location", [r.country, r.city].filter(Boolean).join(" · ").toUpperCase()),
        row("Owner", r.ownerName + (r.createdByName && r.createdBy !== r.ownerId ? ` (added by ${r.createdByName})` : "")),
        row("Name", r.name !== title ? r.name : "")),
      isAdmin() ? el("h3", null, "Who has it") : null,
      !isAdmin() ? null : el("div", { class: "d-ips", testid: "detail-shares" },
        el("span", { class: "owner-tag" }, el("span", { class: "owner-avatar", "aria-hidden": "true" }, (r.ownerName || "?")[0].toUpperCase()), r.ownerName, el("span", { class: "hint" }, " owner")),
        (r.sharedWith || []).map((u) => el("span", { class: "owner-tag" }, el("span", { class: "owner-avatar", "aria-hidden": "true" }, u.username[0].toUpperCase()), u.username))),
      ips.length ? el("h3", null, `Exit IPs seen (${ips.length})`) : null,
      ips.length ? el("div", { class: "d-ips" }, ips.slice(0, 12).map((ip) => el("span", { class: "ip-chip mono" }, ip))) : null,
      el("h3", null, "Recent checks"),
      results.length
        ? el("ol", { class: "d-checks", testid: "detail-checks" }, results.slice().reverse().slice(0, 20).map((x) =>
          el("li", null,
            x.ok ? badge("OK", "ok") : badge("Failed", "bad"),
            el("span", { class: "hint", title: fmtTime(x.t) }, ago(x.t)),
            el("span", { class: "d-check-info" }, x.ok ? [typeof x.ms === "number" ? x.ms + " ms" : "", x.ip || ""].filter(Boolean).join(" · ") : x.error || ""),
            el("span", { class: "hint" }, x.source))))
        : el("p", { class: "hint" }, "No checks yet. Use Check now, or Test in the ProxyDeck extension."),
    ].filter(Boolean));
  }


  let searchTimer = 0;
  search.addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => load(), 250); });
  filter.addEventListener("change", () => load());
  sortSel.addEventListener("change", () => load());
  const detailEmpty = () => el("div", { class: "detail-empty" },
    el("div", { class: "detail-empty-ico", "aria-hidden": "true" }, "⇠"),
    el("strong", null, "Pick a proxy"),
    el("p", { class: "hint" }, "Click a proxy in the list to see its score, check history, exit IPs and login here."));
  const detail = el("aside", { class: "px-detail", testid: "proxy-detail", "aria-label": "Proxy details" }, detailEmpty());
  const listTools = el("div", { class: "list-tools" }, selectAllSlot, countTop);
  const split = el("div", { class: "px-split" },
      el("aside", { class: "px-rail", "aria-label": "Filters and totals" },
        el("div", { class: "rail-card" }, el("h3", null, "Find"), search, filter, sortSel),
        summary),
      el("section", { class: "px-main" }, listTools, bar, listBox, countLine),
      detail);
  root.append(
    pageHead(
      isAdmin() ? "ProxyDeck proxies" : "Your proxies",
      ownerSelect(() => load(), { created: true }),
      el("button", { type: "button", class: "btn", testid: "proxy-refresh", onclick: () => load(true) }, "Refresh"),
      isAdmin() ? el("button", { type: "button", class: "btn", testid: "proxy-bulk", onclick: () => openBulk(load) }, "Bulk add") : null,
      isAdmin() ? el("button", { type: "button", class: "btn primary", testid: "proxy-add", onclick: () => openEditor(null, load) }, "Add proxy") : null,
    ),
    split,
  );
  load();
  return root;
}
