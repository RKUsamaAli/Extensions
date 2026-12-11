// Admin: users, approval, roles, expiry dates (entitlements).
import { usagePanel, subuserPicker } from "../webshare.js";
import { get, post, put, del, qs } from "../api.js";
import { el, table, drawer, confirmDialog, toast, toastError, field, input, select, fmtTime, ago, badge, entitlementBadge, toDateInput, fromDateInput } from "../ui.js";
import { state, EXTS, pageHead, offers, extName } from "../state.js";
import { scoreBand } from "../proxyScore.js";

/** Small score ring (same look as the Proxies page). */
function miniRing(sc) {
  const v = sc && sc.value != null ? sc.value : null;
  const band = scoreBand(v);
  const r = el("span", { class: "ring mini " + ({ good: "ok", fair: "warn", poor: "bad" }[band] || "none") + (sc && sc.stale ? " stale" : ""), title: v == null ? "Not checked" : sc.stale ? `Score ${v}/100 · not checked recently` : `Score ${v}/100` }, el("b", null, v == null ? "–" : String(v)));
  r.style.setProperty("--p", v || 0);
  return r;
}

/**
 * One user at a glance: access, every proxy they have (own + shared with them) and their devices.
 * Shared proxies can be taken away here, and more proxies given to them.
 */
export async function openUserView(u, onChange) {
  const proxiesBox = el("div", { class: "mini-list", testid: "uv-proxies" });
  const devicesBox = el("div", { class: "mini-list", testid: "uv-devices" });
  const proxyCount = el("span", { class: "hint" });
  const deviceCount = el("span", { class: "hint" });
  let changed = false;

  async function loadProxies() {
    if (!offers("proxydeck")) return;
    proxiesBox.replaceChildren(el("span", { class: "hint" }, "Loading…"));
    const r = await get("/proxydeck/proxies" + qs({ owner: u.id, limit: 200, sort: "name" }));
    const items = r.items || [];
    const own = items.filter((p) => p.ownerId === u.id).length;
    proxyCount.textContent = `${own} own · ${items.length - own} shared with ${u.username}`;
    proxiesBox.replaceChildren(...(items.length ? items.map((p) => {
      const server = `${p.host}:${p.port}`;
      const title = !p.name || p.name === server ? p.usernameTemplate || server : p.name;
      const mine = p.ownerId === u.id;
      return el("div", { class: "mini-row static", testid: "uv-proxy" },
        miniRing(p.score),
        el("div", { class: "mini-main" }, el("strong", null, title), el("span", { class: "hint mono" }, server + (p.usernameTemplate && title !== p.usernameTemplate ? " · " + p.usernameTemplate : ""))),
        mine ? badge("Owner", "info") : badge(`Shared · ${p.ownerName}`),
        mine ? null : el("button", { type: "button", class: "btn small danger", testid: "uv-unshare", onclick: async () => {
          await post("/proxydeck/proxies/shares", { ids: [p.id], userIds: [u.id], action: "unshare" });
          toast(`${u.username} no longer has ${title}.`, "ok");
          changed = true;
          await loadProxies();
        } }, "Remove access"));
    }) : [el("p", { class: "hint" }, `${u.username} has no proxies yet. Use “Give proxies”.`)]));
  }

  async function loadDevices() {
    devicesBox.replaceChildren(el("span", { class: "hint" }, "Loading…"));
    const items = (await get("/devices" + qs({ owner: u.id }))).items || [];
    const active = items.filter((d) => !d.revoked);
    deviceCount.textContent = `${active.length} active · ${items.length} in total`;
    devicesBox.replaceChildren(...(items.length ? items.map((d) =>
      el("div", { class: "mini-row static" + (d.revoked ? " muted-card" : ""), testid: "uv-device" },
        el("div", { class: "mini-main" }, el("strong", null, d.name || "Unnamed device"), el("span", { class: "hint" }, `${extName(d.ext)}${d.version ? " · v" + d.version : ""} · seen ${d.lastSeenAt ? ago(d.lastSeenAt) : "never"}`)),
        d.revoked ? badge("Removed", "bad") : el("button", { type: "button", class: "btn small danger", testid: "uv-device-remove", onclick: async () => {
          if (!(await confirmDialog(`Remove "${d.name || "this device"}"? It is signed out at once.`, { okLabel: "Remove" }))) return;
          await del("/devices/" + encodeURIComponent(d.id));
          toast("Device removed.", "ok");
          changed = true;
          await loadDevices();
        } }, "Remove"))) : [el("p", { class: "hint" }, "No devices yet. A device appears when they sign in to an extension.")]));
  }

  /** Pick proxies (anyone's) to share with this user. */
  async function giveProxies() {
    const all = ((await get("/proxydeck/proxies" + qs({ owner: "all", limit: 200, sort: "name" }))).items || []).filter((p) => p.ownerId !== u.id && !(p.sharedWith || []).some((x) => x.id === u.id));
    const chosen = new Set();
    const filter = el("input", { type: "search", placeholder: "Find a proxy (name, server, username, owner)…", "aria-label": "Find a proxy" });
    const list = el("div", { class: "user-picker-list tall" });
    const count = el("span", { class: "hint" });
    const draw = () => {
      const q = filter.value.trim().toLowerCase();
      const rows = all.filter((p) => !q || [p.name, p.host, p.usernameTemplate, p.ownerName].some((v) => String(v || "").toLowerCase().includes(q)));
      list.replaceChildren(...(rows.length ? rows.map((p) => {
        const cb = el("input", { type: "checkbox", checked: chosen.has(p.id) });
        cb.addEventListener("change", () => { cb.checked ? chosen.add(p.id) : chosen.delete(p.id); count.textContent = `${chosen.size} selected`; });
        const server = `${p.host}:${p.port}`;
        return el("label", { class: "check picker-item" }, cb, el("span", null, el("strong", null, !p.name || p.name === server ? p.usernameTemplate || server : p.name), el("span", { class: "hint" }, ` ${server} · ${p.ownerName}`)));
      }) : [el("span", { class: "hint" }, all.length ? "No proxy matches." : "Every proxy is already theirs.")]));
      count.textContent = `${chosen.size} selected`;
    };
    filter.addEventListener("input", draw);
    draw();
    drawer({
      title: `Give proxies to ${u.username}`,
      saveLabel: "Give access",
      wide: true,
      testid: "uv-give",
      body: el("div", { class: "stack wide-stack" }, el("p", { class: "hint" }, `${u.username} can use and check these proxies; only admins can change them.`), el("div", { class: "row picker-head" }, filter, count), list),
      async onSave() {
        if (!chosen.size) throw new Error("Pick at least one proxy.");
        const r = await post("/proxydeck/proxies/shares", { ids: [...chosen], userIds: [u.id], action: "share" });
        toast(`${u.username} got ${r.changed} prox${r.changed === 1 ? "y" : "ies"}.`, "ok");
        changed = true;
        await loadProxies();
      },
    });
  }

  const wsBox = el("div", { class: "stack", testid: "uv-ws" });
  async function loadWebshare() {
    if (!offers("proxydeck")) return;
    const usage = el("div");
    const draw = () => usage.replaceChildren(usagePanel(u.id, { testid: "uv-ws-usage" }));
    wsBox.replaceChildren(await subuserPicker(u, draw), usage);
    draw();
  }

  const ents = u.role === "admin" ? [el("p", { class: "hint" }, "Admin: every extension, no expiry.")] : EXTS.map((x) => {
    const e = (u.entitlements || []).find((y) => y.ext === x.id);
    return el("div", { class: "mini-row static" }, el("div", { class: "mini-main" }, el("strong", null, x.name), el("span", { class: "hint" }, e ? `up to ${e.maxDevices} device${e.maxDevices === 1 ? "" : "s"}` : "no access")), e ? entitlementBadge(e) : badge("No access"));
  });
  drawer({
    title: u.username,
    saveLabel: "Done",
    wide: true,
    testid: "user-view",
    body: el("div", { class: "stack wide-stack uv" },
      el("div", { class: "row uv-head" }, el("span", { class: "avatar big" }, u.username[0].toUpperCase()), el("div", null, el("strong", null, u.username), el("div", { class: "hint" }, [u.role === "admin" ? "Admin" : "User", u.email].filter(Boolean).join(" · "))), el("span", { class: "spacer" }), statusBadge(u)),
      el("h3", null, "Access"), el("div", { class: "mini-list" }, ents),
      offers("proxydeck") ? el("div", { class: "row uv-sec" }, el("h3", null, "Proxies"), proxyCount, el("span", { class: "spacer" }), el("button", { type: "button", class: "btn small primary", testid: "uv-give-btn", onclick: giveProxies }, "Give proxies")) : null,
      offers("proxydeck") ? proxiesBox : null,
      el("div", { class: "row uv-sec" }, el("h3", null, "Devices"), deviceCount),
      devicesBox,
      offers("proxydeck") ? el("div", { class: "row uv-sec" }, el("h3", null, "Webshare usage")) : null,
      offers("proxydeck") ? wsBox : null),
    onSave: () => { if (changed && onChange) onChange(); },
  });
  await Promise.all([loadProxies(), loadDevices(), loadWebshare()]).catch(toastError);
}

const ROLES = [{ value: "user", text: "User" }, { value: "admin", text: "Admin" }];

function statusBadge(u) {
  if (u.pending) return badge("Waiting for approval", "warn");
  if (!u.enabled) return badge("Disabled", "bad");
  return badge("Active", "ok");
}

/** Entitlement rows: checkbox + expiry date + max devices per extension. */
function entitlementEditor(current) {
  const byExt = Object.fromEntries((current || []).map((e) => [e.ext, e]));
  const rows = EXTS.map((x) => {
    const cur = byExt[x.id];
    const on = el("input", { type: "checkbox", checked: !!cur, testid: `ent-${x.id}-enabled`, "aria-label": `Access to ${x.name}` });
    const date = el("input", { type: "date", value: cur ? toDateInput(cur.expiresAt) : "", testid: `ent-${x.id}-expires`, "aria-label": `${x.name} access until` });
    const max = el("input", { type: "number", min: 1, max: 100, value: cur ? cur.maxDevices ?? 2 : 2, testid: `ent-${x.id}-maxDevices`, "aria-label": `${x.name} max devices` });
    const sync = () => { date.disabled = !on.checked; max.disabled = !on.checked; };
    on.addEventListener("change", sync);
    sync();
    const quick = (days) =>
      el("button", {
        type: "button",
        class: "btn small",
        onclick: () => {
          on.checked = true;
          sync();
          const base = date.value ? Math.max(fromDateInput(date.value), Date.now()) : Date.now();
          date.value = toDateInput(base + days * 86_400_000);
        },
      }, `+${days} d`);
    return {
      ext: x.id,
      node: el(
        "div",
        { class: "card", testid: `ent-${x.id}` },
        el("label", { class: "check" }, on, el("strong", null, x.name)),
        el(
          "div",
          { class: "form-grid" },
          el("label", null, "Access until", date, el("span", { class: "hint" }, "Empty = never expires")),
          el("label", null, "Max devices", max),
        ),
        el("div", { class: "row" }, quick(30), quick(90), quick(365), el("button", { type: "button", class: "btn small", onclick: () => { date.value = ""; } }, "Never")),
      ),
      value: () => (on.checked ? { ext: x.id, expiresAt: fromDateInput(date.value), maxDevices: Math.max(1, Number(max.value) || 1) } : null),
    };
  });
  return {
    node: el("div", { class: "stack" }, el("h3", null, "Extension access"), rows.map((r) => r.node)),
    value: () => rows.map((r) => r.value()).filter(Boolean),
  };
}

function fieldError(fields) {
  const e = new Error("Please fix the marked fields.");
  e.body = { fields };
  return e;
}

function openCreate(onDone) {
  const ents = entitlementEditor([]);
  drawer({
    title: "New user",
    saveLabel: "Create user",
    testid: "user-drawer",
    body: el(
      "div",
      { class: "stack" },
      el(
        "div",
        { class: "form-grid" },
        field("Username *", input("username", "", { autocapitalize: "none", spellcheck: "false", testid: "user-username" })),
        field("Password *", input("password", "", { type: "text", autocomplete: "off", testid: "user-password" }), { hint: "At least 8 characters. Give it to the user." }),
        field("Email", input("email", "", { type: "email", testid: "user-email" })),
        field("Role", select("role", ROLES, "user", { testid: "user-role" })),
        field("Note", input("note", "", { testid: "user-note" }), { wide: true }),
      ),
      ents.node,
    ),
    async onSave(form) {
      const v = Object.fromEntries(new FormData(form));
      const f = {};
      if (!/^[A-Za-z0-9._-]{3,40}$/.test(String(v.username || "").trim())) f.username = "3–40 characters: letters, digits, . _ -";
      if (String(v.password || "").length < 8) f.password = "At least 8 characters";
      if (Object.keys(f).length) throw fieldError(f);
      await post("/admin/users", {
        username: v.username.trim(),
        password: v.password,
        email: v.email.trim() || null,
        role: v.role,
        note: v.note.trim() || null,
        entitlements: ents.value(),
      });
      toast(`User ${v.username.trim()} created.`, "ok");
      onDone();
    },
  });
}

function openEdit(u, onDone) {
  const ents = entitlementEditor(u.entitlements);
  const isSelf = u.id === state.user.id;
  const enabled = el("input", { type: "checkbox", name: "enabled", checked: u.enabled && !u.pending, disabled: isSelf, testid: "user-enabled" });
  drawer({
    title: "Edit " + u.username,
    testid: "user-drawer",
    body: el(
      "div",
      { class: "stack" },
      el(
        "div",
        { class: "form-grid" },
        field("Username", input("username", u.username, { autocapitalize: "none", spellcheck: "false", testid: "user-username" })),
        field("Email", input("email", u.email, { type: "email", testid: "user-email" })),
        field("Role", select("role", ROLES, u.role, { disabled: isSelf, testid: "user-role" }), isSelf ? { hint: "You can't change your own role." } : {}),
        field("New password", input("password", "", { type: "text", autocomplete: "off", placeholder: "Leave empty to keep", testid: "user-password" }), { hint: "Setting one signs the user out everywhere." }),
        field("Note", input("note", u.note, { testid: "user-note" }), { wide: true }),
        el("label", { class: "check wide" }, enabled, u.pending ? "Approve and enable this account" : "Account enabled"),
      ),
      ents.node,
    ),
    async onSave(form) {
      const v = Object.fromEntries(new FormData(form));
      const f = {};
      if (!/^[A-Za-z0-9._-]{3,40}$/.test(String(v.username || "").trim())) f.username = "3–40 characters: letters, digits, . _ -";
      if (v.password && v.password.length < 8) f.password = "At least 8 characters";
      if (Object.keys(f).length) throw fieldError(f);
      const patch = { username: v.username.trim(), email: v.email.trim() || null, note: v.note.trim() || null };
      if (!isSelf) {
        patch.role = v.role;
        patch.enabled = enabled.checked;
        if (enabled.checked) patch.pending = false;
      }
      if (v.password) patch.password = v.password;
      await put("/admin/users/" + encodeURIComponent(u.id), patch);
      await put(`/admin/users/${encodeURIComponent(u.id)}/entitlements`, { items: ents.value() });
      toast("User saved.", "ok");
      onDone();
    },
  });
}

export default async function usersPage() {
  const root = el("div");
  const search = el("input", { type: "search", placeholder: "Search username, email, note…", "aria-label": "Search users", testid: "users-search" });
  const statusSel = el("select", { "aria-label": "Status", testid: "users-status" });
  [["", "All statuses"], ["pending", "Waiting for approval"], ["active", "Active"], ["disabled", "Disabled"], ["expiring", "Expiring within 7 days"]].forEach(([v, t]) => statusSel.append(el("option", { value: v }, t)));
  const listBox = el("div");
  let items = [];

  const act = (label, testid, fn, cls = "btn small") =>
    el("button", { type: "button", class: cls, testid, onclick: async () => { try { await fn(); } catch (e) { toastError(e); } } }, label);

  function draw() {
    const term = search.value.trim().toLowerCase();
    const st = statusSel.value;
    const soon = Date.now() + 7 * 86_400_000;
    const rows = items
      .filter((u) => !term || [u.username, u.email, u.note].some((v) => String(v || "").toLowerCase().includes(term)))
      .filter((u) =>
        !st ? true
        : st === "pending" ? u.pending
        : st === "active" ? u.enabled && !u.pending
        : st === "disabled" ? !u.enabled && !u.pending
        : (u.entitlements || []).some((e) => e.expiresAt && e.expiresAt > Date.now() && e.expiresAt < soon),
      );
    const cols = [
      { label: "User", render: (u) => el("div", null, el("strong", null, u.username), u.email ? el("div", { class: "hint" }, u.email) : null) },
      { label: "Role", render: (u) => (u.role === "admin" ? badge("Admin", "info") : "User") },
      { label: "Status", render: (u) => statusBadge(u) },
      ...EXTS.map((x) => ({
        label: x.name,
        render: (u) => {
          if (u.role === "admin") return badge("Always", "info");
          const e = (u.entitlements || []).find((y) => y.ext === x.id);
          return e ? el("span", null, entitlementBadge(e), el("div", { class: "hint" }, `max ${e.maxDevices} devices`)) : badge("No access");
        },
      })),
      ...(offers("proxydeck") ? [{
        label: "Proxies",
        render: (u) => el("button", { type: "button", class: "btn link count-link", testid: "row-proxies", onclick: () => openUserView(u, load), title: "See this user's proxies" },
          el("strong", null, String((u.proxies?.own || 0) + (u.proxies?.shared || 0))),
          el("span", { class: "hint" }, ` ${u.proxies?.own || 0} own · ${u.proxies?.shared || 0} shared`)),
      }] : []),
      {
        label: "Devices",
        render: (u) => el("button", { type: "button", class: "btn link count-link", testid: "row-devices", onclick: () => openUserView(u, load), title: "See this user's devices" },
          el("strong", null, String(u.devices?.active || 0)), el("span", { class: "hint" }, " active")),
      },
      { label: "Last sign-in", render: (u) => el("span", { title: fmtTime(u.lastLoginAt) }, ago(u.lastLoginAt)) },
      {
        label: "",
        class: "actions",
        render: (u) => {
          const self = u.id === state.user.id;
          return el(
            "span",
            null,
            u.pending
              ? act("Approve", "row-approve", async () => {
                  await put("/admin/users/" + encodeURIComponent(u.id), { pending: false, enabled: true });
                  toast(`${u.username} approved. Give them extension access with Edit.`, "ok");
                  load();
                })
              : null,
            act("View", "row-view", () => openUserView(u, load)),
            act("Edit", "row-edit", () => openEdit(u, load)),
            !self && !u.pending
              ? act(u.enabled ? "Disable" : "Enable", "row-toggle", async () => {
                  if (u.enabled && !(await confirmDialog(`Disable ${u.username}? They are signed out everywhere at once.`, { okLabel: "Disable" }))) return;
                  await put("/admin/users/" + encodeURIComponent(u.id), { enabled: !u.enabled });
                  toast(u.enabled ? "User disabled." : "User enabled.", "ok");
                  load();
                })
              : null,
            act("Sign out", "row-signout", async () => {
              if (!(await confirmDialog(`Sign ${u.username} out of every browser and extension?`, { okLabel: "Sign out", danger: false }))) return;
              await post(`/admin/users/${encodeURIComponent(u.id)}/sign-out`);
              toast(`${u.username} was signed out everywhere.`, "ok");
              if (self) location.href = "/login?signedout=1";
            }),
            !self
              ? act("Delete", "row-delete", async () => {
                  if (!(await confirmDialog(`Delete ${u.username} and ALL their entries, proxies, logs and devices? This can't be undone.`))) return;
                  await del("/admin/users/" + encodeURIComponent(u.id));
                  toast("User deleted.", "ok");
                  load();
                }, "btn small danger")
              : null,
          );
        },
      },
    ];
    listBox.textContent = "";
    listBox.append(table(cols, rows, { testid: "users-table", empty: items.length ? "No user matches." : "No users yet." }), el("p", { class: "hint" }, `${rows.length} of ${items.length} users`));
  }

  async function load() {
    try {
      items = (await get("/admin/users")).items || [];
      state.users = items;
    } catch (e) { toastError(e); }
    draw();
  }

  search.addEventListener("input", draw);
  statusSel.addEventListener("change", draw);
  root.append(
    pageHead("Users", el("button", { type: "button", class: "btn primary", testid: "user-create", onclick: () => openCreate(load) }, "New user")),
    el("div", { class: "toolbar" }, search, statusSel),
    listBox,
  );
  await load();
  return root;
}
