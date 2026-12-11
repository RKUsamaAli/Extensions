// Shared panel state + the admin "Owner" filter used by every data page.
import { el } from "./ui.js";

export const state = {
  user: null,
  entitlements: [],
  users: [], // admin only
  owner: "", // "" = me, "all", or a user id
};

/** Every extension OrbitHub knows; limitExts() keeps only those this server offers. */
export const EXTS = [
  { id: "citamate", name: "CitaMate" },
  { id: "proxydeck", name: "ProxyDeck" },
];
/** Keeps (in place) the extensions in `ids` – the server's ENABLED_EXTS. */
export function limitExts(ids) {
  if (!Array.isArray(ids) || !ids.length) return;
  for (let i = EXTS.length - 1; i >= 0; i--) if (!ids.includes(EXTS[i].id)) EXTS.splice(i, 1);
}
export const offers = (id) => EXTS.some((e) => e.id === id);
export const extName = (id) => (EXTS.find((e) => e.id === id) || { name: id }).name;

export const isAdmin = () => !!state.user && state.user.role === "admin";
/** Whether rows from other users are visible (show the Owner column). */
export const showOwner = () => isAdmin() && state.owner !== "";
/** Value for the ?owner= query parameter. */
export const ownerParam = () => (isAdmin() ? state.owner : "");

/** Owner select for admins (null for users). onChange re-renders the page. */
export function ownerSelect(onChange, { created = false } = {}) {
  if (!isAdmin()) return null;
  const s = el("select", { "aria-label": "Owner", testid: "owner-select" });
  s.append(el("option", { value: "" }, "Me"));
  s.append(el("option", { value: "all" }, "All users"));
  if (created) s.append(el("option", { value: "created" }, "Created by me (any owner)"));
  else if (state.owner === "created") state.owner = "all";
  for (const u of state.users) if (u.id !== state.user.id) s.append(el("option", { value: u.id }, u.username));
  s.value = state.owner;
  s.addEventListener("change", () => {
    state.owner = s.value;
    onChange();
  });
  return el("label", { class: "owner-filter" }, el("span", { class: "hint" }, "Owner"), s);
}

/** Page header with title (data-testid=page-title) and right-side actions. */
const SUBTITLES = {
  "Dashboard": "Your extensions, devices and access at a glance",
  "ProxyDeck proxies": "Add, check and switch on the proxies your ProxyDeck users get",
  "Your proxies": "Proxies you can use in ProxyDeck. Your admin adds and changes them; you can check how they work.",
  "Activity": "What the extensions did, newest first",
  "Devices": "Every browser signed in to an extension",
  "My account": "Your profile, password and sign-ins",
  "Users": "Accounts, access per extension and device limits",
  "Settings": "Sign-up, versions, kill switches and log retention",
  "Audit log": "Who changed what, and when",
  "Get the extensions": "Download, install and sign in",
  "Catalog & config": "CitaMate catalog and page selectors",
  "Office availability": "Which offices had appointments, and when",
  "Offices to check": "Province and trámite pairs to watch",
};

/** Page header: a coloured band with the title, a short line under it and the page's actions. */
export function pageHead(title, ...actions) {
  const sub = SUBTITLES[title];
  return el(
    "div",
    { class: "page-head" },
    el("div", { class: "page-title" }, el("h1", { testid: "page-title" }, title), sub ? el("p", { class: "page-sub" }, sub) : null),
    el("div", { class: "page-actions" }, ...actions),
  );
}

/** Owner for a new item: the user picked in the Owner filter, else the signed-in admin. */
export function defaultOwnerId() {
  const o = state.owner;
  return o && o !== "all" && o !== "created" && state.users.some((u) => u.id === o) ? o : state.user.id;
}

/**
 * Admins: "Owner" select for add / edit forms (name="ownerId"). The item then shows in that
 * user's extensions and panel; the admin still manages it. Users: null.
 */
export function ownerField(currentOwnerId, what = "item") {
  if (!isAdmin()) return null;
  const s = el("select", { name: "ownerId", testid: "owner-field" });
  s.append(el("option", { value: state.user.id }, `Me (${state.user.username})`));
  for (const u of state.users) if (u.id !== state.user.id) s.append(el("option", { value: u.id }, u.username + (u.role === "admin" ? " (admin)" : "")));
  s.value = currentOwnerId || defaultOwnerId();
  return el("label", { class: "wide" }, "Owner", s, el("div", { class: "hint" }, `The ${what} appears in this user's extension and panel when they sign in. You can still manage it.`));
}

/**
 * Admins: checkbox list of users with a filter, for sharing. -> element with .value() (array of ids).
 * `exclude`: user id left out (the proxy's owner).
 */
export function userPicker(selectedIds = [], { exclude = null, testid = "user-picker" } = {}) {
  const chosen = new Set(selectedIds);
  const filter = el("input", { type: "search", placeholder: "Find a user…", "aria-label": "Find a user", class: "picker-filter" });
  const box = el("div", { class: "user-picker-list", role: "group", "aria-label": "Users" });
  const count = el("span", { class: "hint" });
  const draw = () => {
    const q = filter.value.trim().toLowerCase();
    const list = state.users.filter((u) => u.id !== exclude && (!q || u.username.toLowerCase().includes(q)));
    box.replaceChildren(...(list.length ? list.map((u) => {
      const cb = el("input", { type: "checkbox", value: u.id, checked: chosen.has(u.id) });
      cb.addEventListener("change", () => { cb.checked ? chosen.add(u.id) : chosen.delete(u.id); count.textContent = `${chosen.size} selected`; });
      return el("label", { class: "check picker-item" }, cb, el("span", { class: "owner-avatar", "aria-hidden": "true" }, u.username[0].toUpperCase()), u.username, u.role === "admin" ? el("span", { class: "hint" }, " admin") : null);
    }) : [el("span", { class: "hint" }, "No users.")]));
    count.textContent = `${chosen.size} selected`;
  };
  filter.addEventListener("input", draw);
  draw();
  const node = el("div", { class: "user-picker", testid }, el("div", { class: "row picker-head" }, filter, count), box);
  node.value = () => [...chosen].filter((id) => id !== exclude);
  return node;
}

/** Owner name, plus "added by …" when someone else (an admin) created it. */
export function ownerCell(r) {
  if (!r.createdBy || r.createdBy === r.ownerId || !r.createdByName) return r.ownerName;
  return el("div", null, r.ownerName, el("div", { class: "hint" }, "added by " + r.createdByName));
}
