// Webshare usage statistics (read-only): key cards and the usage panel used on the
// dashboard, My account and the user overview. Keys are never shown back, only "…last4".
import { get, put, del, qs } from "./api.js";
import { el, toast, badge, ago, fmtDate, setBusy } from "./ui.js";
import { isAdmin } from "./state.js";

const SVG = "http://www.w3.org/2000/svg";
const svg = (tag, attrs = {}) => {
  const n = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  return n;
};

export function fmtBytes(b) {
  if (!b) return "0 MB";
  const gb = b / 1024 ** 3;
  if (gb >= 100) return Math.round(gb) + " GB";
  if (gb >= 1) return gb.toFixed(2) + " GB";
  const mb = b / 1024 ** 2;
  return (mb >= 10 ? Math.round(mb) : mb.toFixed(1)) + " MB";
}

/**
 * Card to connect / replace / disconnect a Webshare API key.
 * `path` = "/webshare/token" (your own) or "/admin/webshare/key" (the admin key).
 */
export function keyCard({ title, intro, status, path, testid, onChange }) {
  const box = el("div", { class: "card ws-key", testid });
  const draw = (st) => {
    const inputEl = el("input", { type: "password", autocomplete: "off", spellcheck: "false", placeholder: "Paste the API key", "aria-label": "Webshare API key", testid: testid + "-input" });
    const err = el("div", { class: "form-error", hidden: true, role: "alert" });
    const save = el("button", { type: "submit", class: "btn primary", testid: testid + "-save" }, st.connected ? "Replace key" : "Connect");
    const form = el("form", { class: "row ws-key-form", novalidate: true }, inputEl, save);
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      err.hidden = true;
      setBusy(save, true, "Checking…");
      try {
        const next = await put(path, { token: inputEl.value.trim() });
        toast("Webshare connected.", "ok");
        draw(next);
        onChange && onChange(next);
      } catch (ex) {
        err.textContent = (ex.fields && ex.fields.token) || ex.message;
        err.hidden = false;
        setBusy(save, false);
      }
    });
    const disconnect = st.connected ? el("button", { type: "button", class: "btn danger small", testid: testid + "-remove", onclick: async (e) => {
      setBusy(e.currentTarget, true, "Removing…");
      const next = await del(path);
      toast("Webshare key removed.", "ok");
      draw(next);
      onChange && onChange(next);
    } }, "Disconnect") : null;
    box.replaceChildren(...[
      el("div", { class: "row ws-key-head" }, el("h2", null, title), el("span", { class: "spacer" }),
        st.connected ? badge("Connected", "ok") : badge("Not connected")),
      el("p", { class: "hint" }, intro),
      st.connected ? el("div", { class: "row ws-key-now" },
        el("span", { class: "mono", testid: testid + "-last4" }, "Key …" + st.last4),
        st.email ? el("span", { class: "hint" }, st.email) : null,
        el("span", { class: "spacer" }), disconnect) : null,
      err, form,
      el("p", { class: "hint small" }, "Find it in Webshare → Dashboard → API keys. The key is stored encrypted and only used to read usage.")].filter(Boolean));
  };
  draw(status || { connected: false });
  return box;
}

/** Daily bandwidth: one series, bars from the baseline, hover tooltip, table view.
 *  Drawn at the box's real width (redrawn on resize) so text stays 11px. */
function dailyChart(daily) {
  const H = 140, top = 16, bottom = 20;
  const n = daily.length;
  const max = Math.max(...daily.map((d) => d.bytes), 1);
  const tip = el("div", { class: "ws-tip", hidden: true, role: "status" });
  const wrap = el("div", { class: "ws-chart-wrap" }, tip);
  const y = (v) => H - bottom - (v / max) * (H - top - bottom);
  const text = (attrs, t) => { const n2 = svg("text", { class: "ws-tick", ...attrs }); n2.textContent = t; return n2; };
  const dayLabel = (d) => fmtDate(Date.parse(d.day + "T12:00:00Z"));
  let lastW = 0;
  function draw(W) {
    if (!W || W === lastW) return;
    lastW = W;
    const step = W / n;
    const gap = step > 6 ? 2 : 1;
    const bw = Math.max(1, step - gap);
    const chart = svg("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H, class: "ws-chart", role: "img", "aria-label": "Bandwidth used per day" });
    chart.append(svg("line", { x1: 0, x2: W, y1: y(max), y2: y(max), class: "ws-grid" }));
    chart.append(svg("line", { x1: 0, x2: W, y1: H - bottom, y2: H - bottom, class: "ws-axis" }));
    chart.append(text({ x: W, y: y(max) - 4, "text-anchor": "end" }, fmtBytes(max)));
    daily.forEach((d, i) => {
      const x = i * step + gap / 2;
      const yt = y(d.bytes), yb = H - bottom;
      if (d.bytes > 0) {
        const r = Math.min(4, bw / 2, yb - yt);
        chart.append(svg("path", { class: "ws-bar", d: `M${x},${yb} V${yt + r} Q${x},${yt} ${x + r},${yt} H${x + bw - r} Q${x + bw},${yt} ${x + bw},${yt + r} V${yb} Z` }));
      }
      const hit = svg("rect", { x: i * step, y: 0, width: step, height: H - bottom, class: "ws-hit" });
      hit.addEventListener("pointerenter", () => {
        tip.replaceChildren(el("strong", null, dayLabel(d)), el("span", null, fmtBytes(d.bytes)),
          el("span", { class: "hint" }, `${d.requests.toLocaleString()} requests${d.failed != null && d.failed ? ` · ${d.failed.toLocaleString()} failed` : ""}`));
        tip.hidden = false;
        tip.style.left = Math.max(0, Math.min(W - 150, (i + 0.5) * step - 75)) + "px";
        hit.classList.add("on");
      });
      hit.addEventListener("pointerleave", () => { tip.hidden = true; hit.classList.remove("on"); });
      chart.append(hit);
    });
    if (n) chart.append(text({ x: 0, y: H - 4, "text-anchor": "start" }, dayLabel(daily[0])), text({ x: W, y: H - 4, "text-anchor": "end" }, dayLabel(daily[n - 1])));
    wrap.replaceChildren(chart, tip);
  }
  const hasFailed = daily.some((d) => d.failed != null);
  const ro = new ResizeObserver((es) => draw(Math.floor(es[0].contentRect.width)));
  ro.observe(wrap);
  const table = el("details", { class: "ws-table" }, el("summary", null, "Show as table"),
    el("table", { class: "table compact" },
      el("thead", null, el("tr", null, el("th", null, "Day"), el("th", null, "Bandwidth"), el("th", null, "Requests"), hasFailed ? el("th", null, "Failed") : null)),
      el("tbody", null, daily.slice().reverse().filter((d) => d.requests || d.bytes).map((d) =>
        el("tr", null, el("td", null, d.day), el("td", null, fmtBytes(d.bytes)), el("td", null, d.requests.toLocaleString()), hasFailed ? el("td", null, d.failed.toLocaleString()) : null)))));
  return el("div", null, wrap, table);
}

/**
 * Usage panel for a user (null = me). Default period: the current billing cycle, like
 * Webshare's dashboard. Customers get usage only (used, left, reset date, requests);
 * the server adds failures and error reasons for admins only.
 */
export function usagePanel(userId = null, { emptyAction = null, testid = "ws-usage" } = {}) {
  const root = el("div", { class: "ws-usage", testid });
  let days = "cycle";
  async function load() {
    root.replaceChildren(el("div", { class: "ws-loading" }, el("span", { class: "skel line" }), el("span", { class: "skel block" })));
    let u;
    try {
      u = await get("/webshare/usage" + qs({ user: userId || "", days }));
    } catch (ex) {
      root.replaceChildren(el("p", { class: "hint", testid: testid + "-error" }, "Usage is not available right now. Please try again later."), isAdmin() ? el("p", { class: "hint small" }, ex.message) : "");
      return;
    }
    if (!u.connected) {
      root.replaceChildren(el("p", { class: "hint", testid: testid + "-empty" }, u.reason), emptyAction || "");
      return;
    }
    const cycle = u.period === "cycle";
    const pctRaw = u.limitBytes ? (u.bandwidthBytes / u.limitBytes) * 100 : null;
    const over = pctRaw !== null && pctRaw > 100;
    const tone = pctRaw === null ? "" : pctRaw >= 100 ? "bad" : pctRaw >= 80 ? "warn" : "";
    const resets = cycle && u.cycleEnd ? u.cycleEnd : null;
    const daysLeft = resets ? Math.max(0, Math.ceil((resets - Date.now()) / 86400000)) : null;
    const admin = Array.isArray(u.errorReasons);
    const range = el("div", { class: "seg ws-range", role: "group", "aria-label": "Period" },
      [["cycle", "This cycle"], ["7", "7 days"], ["30", "30 days"], ["89", "90 days"]].map(([v, t]) =>
        el("button", { type: "button", class: "seg-btn" + (String(days) === v ? " on" : ""), "aria-pressed": String(String(days) === v), testid: "ws-range-" + v, onclick: () => { days = v; load(); } }, t)));
    const meter = el("div", { class: "ws-meter " + tone, role: "meter", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(Math.round(Math.min(100, pctRaw || 0))), "aria-label": "Bandwidth used" }, el("span"));
    meter.firstChild.style.width = Math.min(100, pctRaw ?? 0) + "%";
    const periodText = cycle ? `this billing cycle (since ${fmtDate(u.from)})` : `the last ${u.days} days`;
    const tiles = admin
      ? [
          [u.requests.toLocaleString(), "requests"],
          [u.requests ? ((u.successful / u.requests) * 100).toFixed(1) + "%" : "—", "success rate"],
          [u.failed.toLocaleString(), "failed", u.requests && u.failed / u.requests >= 0.05 ? "bad-text" : ""],
        ]
      : [
          [u.requests.toLocaleString(), "requests"],
          u.limitBytes && cycle ? [fmtBytes(u.remainingBytes), "left this cycle"] : null,
          daysLeft !== null ? [String(daysLeft), daysLeft === 1 ? "day until reset" : "days until reset"] : null,
        ].filter(Boolean);
    root.replaceChildren(...[
      el("div", { class: "row ws-head" },
        el("div", { class: "mini-main" }, el("strong", null, u.label), el("span", { class: "hint" }, { own: "Own Webshare key", subuser: "Webshare sub-user", account: "Whole Webshare account" }[u.source] + (u.lastRequestAt ? " · last used " + ago(u.lastRequestAt) : ""))),
        el("span", { class: "spacer" }), range),
      el("div", { class: "ws-hero" },
        el("b", { testid: testid + "-used" }, fmtBytes(u.bandwidthBytes)),
        el("span", { class: "hint" }, u.limitBytes && cycle ? ` of ${fmtBytes(u.limitBytes)} · ${Math.round(pctRaw)}%` : ` used in ${periodText}`)),
      u.limitBytes && cycle ? meter : null,
      u.limitBytes && cycle ? el("p", { class: "hint ws-left", testid: testid + "-left" },
        over ? `Limit reached: ${fmtBytes(u.bandwidthBytes - u.limitBytes)} over` : `${fmtBytes(u.remainingBytes)} left`,
        resets ? ` · resets ${fmtDate(resets)}` : "") : null,
      cycle && !u.limitBytes ? el("p", { class: "hint ws-left" }, "No bandwidth limit" + (resets ? ` · cycle ends ${fmtDate(resets)}` : "")) : null,
      admin && u.projectedBytes && u.limitBytes && u.projectedBytes > u.limitBytes && !over
        ? el("div", { class: "ws-note warn" }, `At this pace about ${fmtBytes(u.projectedBytes)} will be used by ${fmtDate(resets)}, more than the ${fmtBytes(u.limitBytes)} limit.`)
        : null,
      el("div", { class: "health-strip ws-strip" }, tiles.map(([v, label, cls]) => el("div", null, el("b", { class: cls || "" }, v), el("span", { class: "hint" }, label)))),
      el("h3", null, cycle ? "Bandwidth per day (this cycle)" : `Bandwidth per day (last ${u.days} days)`),
      dailyChart(u.daily),
      admin && u.errorReasons.length ? el("h3", null, "Top errors (admins only)") : null,
      admin && u.errorReasons.length ? el("div", { class: "mini-list" }, u.errorReasons.map((e) =>
        el("div", { class: "mini-row static", title: e.howToFix || "" },
          el("div", { class: "mini-main" }, el("strong", { class: "mono" }, e.reason), el("span", { class: "hint ellipsis" }, e.howToFix || (e.httpStatus ? "HTTP " + e.httpStatus : ""))),
          el("span", { class: "hint" }, e.count.toLocaleString())))) : null].filter(Boolean));
  }
  load();
  return root;
}

/** Admin: pick which Webshare sub-user a user is (or none). */
export async function subuserPicker(user, onChange) {
  const box = el("div", { class: "ws-link", testid: "uv-ws-link" });
  const link = await get(`/admin/users/${encodeURIComponent(user.id)}/webshare`);
  if (!link.orgConnected) {
    box.append(el("p", { class: "hint" }, "Connect your Webshare API key in ", el("a", { href: "#settings" }, "Settings"), " to link this user to a sub-user."));
    return box;
  }
  let subs = [];
  try {
    subs = (await get("/admin/webshare/subusers")).items || [];
  } catch (ex) {
    box.append(el("p", { class: "hint bad-text" }, ex.message));
    return box;
  }
  const sel = el("select", { "aria-label": "Webshare sub-user", testid: "uv-ws-select" },
    el("option", { value: "" }, "Not linked"),
    subs.map((s) => el("option", { value: s.id, selected: link.subuser && link.subuser.id === s.id }, `${s.label}${s.limitGb ? ` · ${s.limitGb} GB` : ""}`)));
  sel.addEventListener("change", async () => {
    sel.disabled = true;
    try {
      const r = await put(`/admin/users/${encodeURIComponent(user.id)}/webshare`, { subuserId: sel.value || null });
      toast(r.subuser ? `${user.username} is linked to ${r.subuser.label}.` : `${user.username} is no longer linked.`, "ok");
      onChange && onChange();
    } catch (ex) {
      toast(ex.message, "error");
    } finally {
      sel.disabled = false;
    }
  });
  box.append(el("label", { class: "row ws-link-row" }, el("span", null, "Sub-user"), sel));
  if (link.own.connected) box.append(el("p", { class: "hint" }, `${user.username} also added their own key (…${link.own.last4}); that one is used for their stats.`));
  return box;
}

/**
 * Admins: the sites that fail most through the proxy (Webshare's log of failed requests),
 * with a button to let a site skip the proxy (Settings → Sites that skip the proxy).
 */
export function failingSites({ testid = "ws-failing" } = {}) {
  const root = el("div", { class: "ws-failing", testid });
  async function load() {
    root.replaceChildren(el("div", { class: "ws-loading" }, el("span", { class: "skel line" }), el("span", { class: "skel block" })));
    let f, bypass;
    try {
      [f, { values: { proxyBypass: bypass } }] = await Promise.all([get("/admin/webshare/failing-sites?days=7"), get("/admin/settings")]);
    } catch (ex) {
      root.replaceChildren(el("p", { class: "hint" }, "Couldn't load the failed requests: " + ex.message));
      return;
    }
    const skipped = (host) => (bypass || []).some((d) => host === d || host.endsWith("." + d));
    const rows = f.items.map((s) => {
      const top = s.reasons[0] || {};
      const btn = skipped(s.host)
        ? badge("Skips the proxy", "ok")
        : el("button", { type: "button", class: "btn small", testid: "ws-skip", title: "Send this site directly, not through the proxy", onclick: async (e) => {
            setBusy(e.currentTarget, true, "Saving…");
            try {
              const r = await put("/admin/settings", { proxyBypass: [...(bypass || []), s.host] });
              bypass = r.values.proxyBypass;
              toast(`${s.host} now skips the proxy. Extensions pick it up within 5 minutes.`, "ok");
              load();
            } catch (ex) {
              toast(ex.message, "error");
              setBusy(e.currentTarget, false);
            }
          } }, "Skip proxy");
      return el("div", { class: "mini-row static", title: top.howToFix || "" },
        el("div", { class: "mini-main" },
          el("strong", { class: "mono" }, s.host),
          el("span", { class: "hint ellipsis" }, s.reasons.map((r) => `${r.reason} ×${r.count}`).join(" · "))),
        el("span", { class: "hint" }, s.count.toLocaleString()),
        btn);
    });
    root.replaceChildren(...[
      el("p", { class: "hint" }, f.sampled
        ? `From the last ${f.sampled.toLocaleString()} failed requests (${f.days} days). Sites that fail all the time, or that don't need a Spanish IP, can skip the proxy: they then load directly and stop counting as failures or bandwidth.`
        : "No failed requests in the last 7 days."),
      rows.length ? el("div", { class: "mini-list" }, rows) : null,
    ].filter(Boolean));
  }
  load();
  return root;
}
