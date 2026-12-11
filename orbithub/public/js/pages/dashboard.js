// Dashboard: key numbers on top, then proxy health + recent activity (left) and
// access, the extension download and devices (right).
import { get, qs } from "../api.js";
import { el, entitlementBadge, ago, fmtTime, badge, refreshing } from "../ui.js";
import { state, EXTS, extName, ownerParam, ownerSelect, pageHead, isAdmin, offers } from "../state.js";
import { EXTENSIONS, latestOf } from "../extensions.js";
import { scoreBand } from "../proxyScore.js";
import { usagePanel, failingSites } from "../webshare.js";

const BAND_TONE = { good: "ok", fair: "warn", poor: "bad", none: "none" };
const LEVEL = { info: ["Info", "info"], warn: ["Warning", "warn"], error: ["Error", "bad"] };
const humanEvent = (e) => { const t = String(e || "event").replace(/_/g, " ").replace(/\bip\b/gi, "IP"); return t.charAt(0).toUpperCase() + t.slice(1); };

const panel = (title, link, ...kids) =>
  el("section", { class: "card dash-card" },
    el("div", { class: "dash-card-head" }, el("h2", null, title), link ? el("a", { href: link[0], class: "dash-link" }, link[1] + " →") : null),
    ...kids);

/** Small score ring + name row (best / failing proxies). */
function proxyRow(p) {
  const v = p.score ? p.score.value : null;
  const band = scoreBand(v);
  const ring = el("span", { class: "ring mini " + BAND_TONE[band] + (p.score && p.score.stale ? " stale" : ""), title: p.score && p.score.stale ? "Not checked recently" : "" }, el("b", null, v === null ? "–" : String(v)));
  ring.style.setProperty("--p", v || 0);
  const server = `${p.host}:${p.port}`;
  const title = !p.name || p.name === server ? p.usernameTemplate || server : p.name;
  const sc = p.score || {};
  return el("a", { class: "mini-row", href: "#proxies", title },
    ring,
    el("div", { class: "mini-main" }, el("strong", null, title), el("span", { class: "hint mono" }, server)),
    el("span", { class: "hint" }, sc.medianMs != null ? sc.medianMs + " ms" : sc.samples ? "no answer" : "not checked"));
}

export default async function dashboard() {
  const root = el("div");
  async function load() {
    const owner = ownerParam();
    const pd = offers("proxydeck");
    const [d, dl, best, failing, logs, devices, wsKey] = await Promise.all([
      get("/dashboard" + qs({ owner })),
      get("/downloads").catch(() => ({ items: [] })),
      pd ? get("/proxydeck/proxies" + qs({ owner, sort: "score", limit: 5 })).catch(() => null) : null,
      pd ? get("/proxydeck/proxies" + qs({ owner, filter: "failing", sort: "recent", limit: 5 })).catch(() => null) : null,
      pd ? get("/proxydeck/logs" + qs({ owner, limit: 8 })).catch(() => ({ items: [] })) : null,
      get("/devices" + qs({ owner })).catch(() => ({ items: [] })),
      pd && isAdmin() ? get("/admin/webshare/key").catch(() => null) : null,
    ]);
    const c = d.counts || {};
    const m = best && best.summary ? best.summary : null;
    const activeDevices = (devices.items || []).filter((x) => !x.revoked);

    // Key numbers
    const tiles = [
      pd && ["Proxies", c.proxies, m ? (m.disabled ? `${m.disabled} switched off` : "all switched on") : "", "#proxies", ""],
      pd && m && ["Healthy", m.good, "score 80 or more", "#proxies", m.good ? "good" : ""],
      pd && m && ["Failing", m.failing, "latest check failed", "#proxies", m.failing ? "bad" : ""],
      pd && m && ["Success rate", m.successRatio === null ? "—" : Math.round(m.successRatio * 100) + "%", m.lastChecked ? "last check " + ago(m.lastChecked) : "no checks yet", "#proxies", ""],
      offers("citamate") && ["CitaMate entries", c.profiles, "", "#entries", ""],
      ["Devices", activeDevices.length, `${(devices.items || []).length} in total`, "#devices", ""],
      c.users != null && ["Users", c.users, "accounts", "#users", ""],
    ].filter(Boolean);

    // Left column
    const left = [];
    if (pd) {
      left.push(panel("Proxy health", ["#proxies", "All proxies"],
        m ? el("div", { class: "health-strip" },
          el("div", null, el("b", null, String(m.good)), el("span", { class: "hint" }, "good")),
          el("div", null, el("b", null, m.successRatio === null ? "—" : Math.round(m.successRatio * 100) + "%"), el("span", { class: "hint" }, "success rate")),
          el("div", null, el("b", { class: m.failing ? "bad-text" : "" }, String(m.failing)), el("span", { class: "hint" }, "failing")),
          el("div", null, el("b", null, String(m.neverChecked || 0)), el("span", { class: "hint" }, "not checked")),
          el("div", null, el("b", null, m.medianMs === null ? "—" : m.medianMs + " ms"), el("span", { class: "hint" }, "median speed"))) : null,
        el("div", { class: "dash-two" },
          el("div", null, el("h3", null, "Best"), (best && best.items || []).length ? (best.items || []).map(proxyRow) : el("p", { class: "hint" }, "No proxies yet.")),
          el("div", null, el("h3", null, "Needs attention"), (failing && failing.items || []).length ? failing.items.map(proxyRow) : el("p", { class: "hint ok-text" }, "Nothing failing. ✓")))));
      // Webshare usage: me, or the user picked in "Showing" (admins). Hidden for "All users".
      const sel = isAdmin() ? state.owner : "";
      if (sel !== "all" && sel !== "created") {
        const who = sel || null;
        left.push(panel("Webshare usage", who ? null : ["#account", "My account"],
          usagePanel(who, { testid: "dash-ws-usage", emptyAction: who ? null : el("a", { class: "btn small", href: isAdmin() ? "#settings" : "#account" }, isAdmin() ? "Connect in Settings" : "Add your Webshare key") })));
        if (isAdmin() && !who && wsKey && wsKey.connected) {
          left.push(panel("Failing sites", ["#settings", "Sites that skip the proxy"], failingSites({ testid: "dash-ws-failing" })));
        }
      }
      const items = (logs && logs.items || []).slice().reverse();
      left.push(panel("Recent activity", ["#activity", "All activity"],
        items.length
          ? el("ol", { class: "mini-feed", testid: "dash-activity" }, items.map((r) =>
            el("li", null,
              LEVEL[r.level] ? badge(LEVEL[r.level][0], LEVEL[r.level][1]) : badge(r.level || "—"),
              el("div", { class: "mini-main" }, el("strong", null, humanEvent(r.event)), el("span", { class: "hint" }, [r.profile, r.detail].filter(Boolean).join(" · "))),
              el("span", { class: "hint", title: fmtTime(r.t) }, ago(r.t)))))
          : el("p", { class: "hint" }, "No activity yet. It appears here when the extension connects, checks or switches proxies.")));
    }

    // Right column
    const ents = d.entitlements || state.entitlements;
    const accessRows = ents.length || state.owner ? ents : EXTS.map((e) => ({ ext: e.id, missing: true }));
    const right = [
      panel(state.owner ? "Access" : "My access", null,
        isAdmin() && !state.owner ? el("p", { class: "hint" }, "Admins can use every extension without an expiry date.") : null,
        accessRows.length
          ? el("div", { class: "mini-list", testid: "entitlements" }, accessRows.map((r) =>
            el("div", { class: "mini-row static" },
              el("div", { class: "mini-main" }, el("strong", null, extName(r.ext)), el("span", { class: "hint" }, r.missing ? "no access" : `up to ${r.maxDevices ?? "any number of"} device${r.maxDevices === 1 ? "" : "s"}`)),
              entitlementBadge(r.missing ? null : r))))
          : el("p", { class: "hint" }, "No access to any extension yet. Ask the admin.")),
      panel("Get the extension", ["#downloads", "Install guide"],
        el("div", { class: "mini-list", testid: "dashboard-downloads" }, EXTENSIONS.map((x) => {
          const pkg = latestOf(dl.items, x.id);
          return el("div", { class: "mini-row static" },
            el("img", { src: x.icon, alt: "", width: "36", height: "36", class: "mini-icon" }),
            el("div", { class: "mini-main" }, el("strong", null, x.name), el("span", { class: "hint" }, pkg ? "Version " + pkg.version : "Not built yet")),
            pkg ? el("a", { class: "btn primary small", href: pkg.url, download: pkg.file, testid: "dashboard-download-" + x.id }, "Download") : null);
        }))),
      panel("Devices", ["#devices", "All devices"],
        activeDevices.length
          ? el("div", { class: "mini-list" }, activeDevices.slice(0, 4).map((x) =>
            el("div", { class: "mini-row static" },
              el("div", { class: "mini-main" }, el("strong", null, x.name || "Unnamed device"), el("span", { class: "hint" }, `${extName(x.ext)}${x.version ? " · v" + x.version : ""}`)),
              el("span", { class: "hint", title: fmtTime(x.lastSeenAt) }, x.lastSeenAt ? ago(x.lastSeenAt) : "never"))))
          : el("p", { class: "hint" }, "No devices yet. Sign in to the extension to add one.")),
    ];

    root.textContent = "";
    root.append(
      pageHead("Dashboard", ownerSelect(() => refreshing(root, load))),
      el("div", { class: "grid dash-tiles", testid: "stats" },
        tiles.map(([label, n, note, href, tone]) =>
          el("a", { class: "card stat" + (tone ? " " + tone : ""), href, testid: "stat" }, el("b", null, String(n ?? 0)), el("span", null, label), note ? el("small", null, note) : null))),
      el("div", { class: "dash-grid" }, el("div", { class: "dash-col" }, left.length ? left : right.slice(0, 1)), el("div", { class: "dash-col" }, left.length ? right : right.slice(1))),
    );
  }
  await load();
  return root;
}
