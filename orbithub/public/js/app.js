// Panel shell: session restore, role-based nav, hash router, owner filter.
import { get, refresh, logout, goLogin, tokenRole } from "./api.js";
import { el, toastError, skeletonPage } from "./ui.js";
import { state, limitExts, offers } from "./state.js";
import { limitExtensions } from "./extensions.js";
import dashboard from "./pages/dashboard.js";
import entries from "./pages/entries.js";
import proxies from "./pages/proxies.js";
import activity from "./pages/activity.js";
import devices from "./pages/devices.js";
import account from "./pages/account.js";
import users from "./pages/users.js";
import settings from "./pages/settings.js";
import config from "./pages/config.js";
import audit from "./pages/audit.js";
import downloads from "./pages/downloads.js";
import offices from "./pages/offices.js";
import availability from "./pages/availability.js";
import { startAlerts } from "./alerts.js";

const ROUTES = { dashboard, downloads, entries, offices, availability, proxies, activity, devices, account, users, settings, config, audit };
const ADMIN_ROUTES = new Set(["users", "settings", "config", "audit"]);
/** Pages that belong to one extension: hidden when this server doesn't offer it. */
const ROUTE_EXT = { entries: "citamate", offices: "citamate", availability: "citamate", config: "citamate", proxies: "proxydeck" };

const main = document.getElementById("main");
const nav = document.getElementById("nav");
const userMenu = document.getElementById("userMenu");
const userBtn = document.getElementById("userBtn");
let renderSeq = 0;

async function boot() {
  try {
    await refresh();
  } catch (_) {
    goLogin(false);
    return;
  }
  // In parallel: who am I, and (admins) the user list for the Owner filters.
  const usersReq = tokenRole() === "admin" ? get("/admin/users").then((r) => r.items || [], () => []) : Promise.resolve([]);
  try {
    const me = await get("/auth/me");
    state.user = me.user;
    state.entitlements = me.entitlements || [];
    limitExts(me.exts);
    limitExtensions(me.exts);
  } catch (e) {
    toastError(e);
    return;
  }
  const isAdmin = state.user.role === "admin";
  document.querySelectorAll(".admin-only").forEach((n) => (n.hidden = !isAdmin));
  document.querySelectorAll("[data-ext]").forEach((n) => {
    if (!offers(n.dataset.ext)) n.remove();
  });
  document.getElementById("whoName").textContent = state.user.username;
  const initial = (state.user.username[0] || "?").toUpperCase();
  document.getElementById("avatar").textContent = initial;
  document.getElementById("avatarBig").textContent = initial;
  state.users = isAdmin ? await usersReq : [];
  window.addEventListener("hashchange", render);
  render();
  // Office alerts: bell in the top bar + live stream (only with CitaMate access).
  if (offers("citamate")) startAlerts(document.getElementById("alertsSlot"));
}

export async function render() {
  const seq = ++renderSeq;
  let name = (location.hash || "#dashboard").slice(1).split("?")[0];
  if (!ROUTES[name] || (ADMIN_ROUTES.has(name) && state.user.role !== "admin") || (ROUTE_EXT[name] && !offers(ROUTE_EXT[name]))) name = "dashboard";
  document.querySelectorAll("a[data-route]").forEach((a) => {
    if (a.dataset.route === name) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  });
  nav.classList.remove("open");
  document.getElementById("menuBtn").setAttribute("aria-expanded", "false");
  setUserMenu(false);
  // The user icon shows when one of its pages is open.
  userBtn.classList.toggle("current", !!userMenu.querySelector(`a[data-route="${name}"]`));
  main.textContent = "";
  main.append(skeletonPage());
  try {
    const node = await ROUTES[name]();
    if (seq !== renderSeq) return; // user navigated away meanwhile
    main.textContent = "";
    main.append(node);
    main.focus({ preventScroll: true });
  } catch (e) {
    if (seq !== renderSeq) return;
    main.textContent = "";
    main.append(el("div", { class: "card" }, el("p", { class: "form-error" }, e.message || "Could not load this page.")));
  }
}

document.getElementById("signOut").addEventListener("click", async () => {
  await logout();
  location.href = "/login?signedout=1";
});
document.getElementById("menuBtn").addEventListener("click", (e) => {
  const open = nav.classList.toggle("open");
  e.currentTarget.setAttribute("aria-expanded", String(open));
  if (open) setUserMenu(false);
});

function setUserMenu(open) {
  userMenu.hidden = !open;
  userBtn.setAttribute("aria-expanded", String(open));
}
userBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  const open = userMenu.hidden;
  setUserMenu(open);
  if (open) {
    nav.classList.remove("open");
    document.getElementById("menuBtn").setAttribute("aria-expanded", "false");
  }
});
document.addEventListener("click", (e) => {
  if (!userMenu.hidden && !userMenu.contains(e.target) && !userBtn.contains(e.target)) setUserMenu(false);
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !userMenu.hidden) {
    setUserMenu(false);
    userBtn.focus();
  }
});

boot();
