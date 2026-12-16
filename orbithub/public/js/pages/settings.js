import { get, put } from "../api.js";
import { el, field, toast, showFormError, busySubmit } from "../ui.js";
import { EXTS, pageHead, offers } from "../state.js";
import { keyCard } from "../webshare.js";

export default async function settingsPage() {
  const [{ values: v }, wsKey] = await Promise.all([get("/admin/settings"), offers("proxydeck") ? get("/admin/webshare/key").catch(() => null) : null]);
  const err = el("div", { class: "form-error", hidden: true, role: "alert" });
  const allowSignup = el("input", { type: "checkbox", name: "allowSignup", checked: !!v.allowSignup, testid: "settings-allowSignup" });
  const retention = el("input", { type: "number", name: "logRetentionDays", min: 1, max: 3650, value: v.logRetentionDays ?? 90, testid: "settings-logRetentionDays" });
  const iosMin = el("input", { type: "text", value: v.iosMinVersion && v.iosMinVersion !== "0.0.0" ? v.iosMinVersion : "", placeholder: "e.g. 1.0.0", pattern: "\\d+(\\.\\d+){0,3}", testid: "settings-iosMinVersion" });
  const perExt = EXTS.map((x) => {
    const enabled = el("input", { type: "checkbox", checked: !(v.enabled && v.enabled[x.id] === false), testid: `settings-enabled-${x.id}` });
    const minVersion = el("input", { type: "text", value: (v.minVersion && v.minVersion[x.id]) || "", placeholder: "e.g. 1.6.0", pattern: "\\d+(\\.\\d+){0,3}", testid: `settings-minVersion-${x.id}` });
    return {
      x,
      enabled,
      minVersion,
      node: el(
        "div",
        { class: "card" },
        el("h3", null, x.name),
        el("label", { class: "check" }, enabled, "Extension switched on"),
        el("p", { class: "hint" }, "Switched off: every install shows \"switched off by admin\" and stops working."),
        field("Minimum version", minVersion, { hint: "Older installs are asked to update. Empty = any version." }),
        x.id === "proxydeck" ? field("Minimum iPhone app version", iosMin, { hint: "The ProxyDeck iPhone app has its own version numbers. Empty = any version." }) : null,
      ),
    };
  });
  const bypass = el("textarea", { rows: 6, spellcheck: "false", placeholder: "example.com", testid: "settings-proxyBypass" });
  bypass.value = (v.proxyBypass || []).join("\n");
  const bypassCard = offers("proxydeck") ? el("div", { class: "card" },
    el("h2", null, "Sites that skip the proxy"),
    el("p", { class: "hint" }, "One site per line. These load directly, not through the proxy: use it for sites that keep failing through the proxy or don't need it (it also saves bandwidth). \"example.com\" includes its subdomains. The browser's own update and safe-browsing services always skip the proxy. Extensions pick up changes within 5 minutes."),
    bypass) : null;
  // Which sites use the proxy: everything (minus the list above) or only a list of sites.
  const modeAll = el("input", { type: "radio", name: "proxyMode", value: "all", checked: v.proxyMode !== "only", testid: "settings-proxyMode-all" });
  const modeOnly = el("input", { type: "radio", name: "proxyMode", value: "only", checked: v.proxyMode === "only", testid: "settings-proxyMode-only" });
  const only = el("textarea", { rows: 6, spellcheck: "false", placeholder: "example.com", testid: "settings-proxyOnly" });
  only.value = (v.proxyOnly || []).join("\n");
  const onlyBox = el("div", { class: "stack" },
    el("p", { class: "hint" }, "One site per line. Only these go through the proxy; every other site and app connects directly, which saves proxy bandwidth. \"example.com\" includes its subdomains. Add every domain a site needs (its login, API and captcha domains too), or the site may see two different IPs."),
    only);
  const syncMode = () => { onlyBox.hidden = !modeOnly.checked; };
  modeAll.addEventListener("change", syncMode);
  modeOnly.addEventListener("change", syncMode);
  syncMode();
  const modeCard = bypassCard ? el("div", { class: "card", testid: "settings-mode-card" },
    el("h2", null, "Which sites use the proxy"),
    el("label", { class: "check" }, modeAll, "Every site (except the sites that skip the proxy above)"),
    el("label", { class: "check" }, modeOnly, "Only these sites"),
    onlyBox,
    el("p", { class: "hint" }, "ProxyDeck and the iPhone app pick up changes within 5 minutes.")) : null;
  const ipRep = el("input", { type: "checkbox", name: "ipReputation", checked: !!v.ipReputation, testid: "settings-ipReputation" });
  const repCard = bypassCard ? el("div", { class: "card" },
    el("h2", null, "Exit IP reputation"),
    el("label", { class: "check" }, ipRep, "Check proxy exit IPs at proxycheck.io"),
    el("p", { class: "hint" }, "Shows a risk score (0–100) and flags (known proxy, VPN, datacenter, Tor, compromised) next to each proxy's exit IP, so you can see when a site may block or challenge it. Each exit IP is sent to proxycheck.io once a day at most. Without a key it allows 100 lookups a day; for more, put a free key in PROXYCHECK_KEY on the server.")) : null;
  const trace = el("input", { type: "checkbox", name: "loginTrace", checked: !!v.loginTrace, testid: "settings-loginTrace" });
  const traceCard = bypassCard ? el("div", { class: "card" },
    el("h2", null, "Login trace (debugging)"),
    el("label", { class: "check" }, trace, "Log every proxy login and 407 in ProxyDeck"),
    el("p", { class: "hint" }, "Turn on when a user has proxy login problems: the logs then show each login the proxy asks for, the username sent (never the password), and every 407. Turn it off again afterwards: it makes the extension watch every request, which costs a little speed, mostly on phones. Takes effect within 5 minutes.")) : null;
  const form = el(
    "form",
    { novalidate: true, testid: "settings-form" },
    err,
    bypassCard,
    modeCard,
    repCard,
    traceCard,
    el(
      "div",
      { class: "card" },
      el("h2", null, "Accounts"),
      el("label", { class: "check" }, allowSignup, "Allow sign-ups (new accounts wait for approval)"),
    ),
    perExt.map((p) => p.node),
    el("div", { class: "card" }, el("h2", null, "Data"), el("div", { class: "stack" }, field("Keep logs for (days)", retention, { hint: "Older log records and office sightings are deleted every night." }))),
    el("div", { class: "toolbar" }, el("button", { type: "submit", class: "btn primary", testid: "settings-save" }, "Save settings")),
  );
  form.addEventListener("submit", busySubmit(form, async () => {
    err.hidden = true;
    try {
      for (const p of perExt) {
        const mv = p.minVersion.value.trim();
        if (mv && !/^\d+(\.\d+){0,3}$/.test(mv)) throw new Error(`${p.x.name}: minimum version must look like 1.6.0`);
      }
      const values = {
        allowSignup: allowSignup.checked,
        logRetentionDays: Math.max(1, Number(retention.value) || 90),
        ...(EXTS.some((x) => x.id === "proxydeck") ? { iosMinVersion: iosMin.value.trim() || null } : {}),
        minVersion: Object.fromEntries(perExt.map((p) => [p.x.id, p.minVersion.value.trim() || null])),
        enabled: Object.fromEntries(perExt.map((p) => [p.x.id, p.enabled.checked])),
        ...(bypassCard ? { proxyBypass: bypass.value.split(/[\s,]+/).filter(Boolean), ipReputation: ipRep.checked, loginTrace: trace.checked, proxyMode: modeOnly.checked ? "only" : "all", proxyOnly: only.value.split(/[\s,]+/).filter(Boolean) } : {}),
      };
      const saved = await put("/admin/settings", values);
      if (bypassCard) bypass.value = (saved.values.proxyBypass || []).join("\n");
      if (bypassCard) only.value = (saved.values.proxyOnly || []).join("\n");
      toast("Settings saved.", "ok");
    } catch (ex) {
      showFormError(form, err, ex && ex.body && ex.body.fields && ex.body.fields.proxyBypass ? new Error("Sites that skip the proxy: " + ex.body.fields.proxyBypass)
        : ex && ex.body && ex.body.fields && ex.body.fields.proxyOnly ? new Error("Only these sites: " + ex.body.fields.proxyOnly) : ex);
    }
  }, "Saving…"));
  const wsCard = wsKey ? keyCard({
    title: "Webshare",
    intro: "Your Webshare API key. Used only to read usage: the whole account on your dashboard, and per user once you link them to a Webshare sub-user (Users → View).",
    status: wsKey,
    path: "/admin/webshare/key",
    testid: "settings-ws-key",
  }) : null;
  return el("div", null, pageHead("Settings"), wsCard, form);
}
