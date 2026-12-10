// Devices: every browser signed in to an extension. Split layout like Proxies.
import { get, del, qs } from "../api.js";
import { el, toast, toastError, confirmDialog, fmtTime, ago, badge, skeletonCards, skeletonTiles, refreshing } from "../ui.js";
import { state, ownerParam, ownerSelect, pageHead, isAdmin, extName, EXTS } from "../state.js";
import { railCard, railTotals, splitLayout, detailHead, kvRows, markPicked } from "../layout.js";

const DAY = 24 * 3600 * 1000;

/** Browser name from the device name the extension sends ("Chrome on macOS" …). */
function browserGlyph(name) {
  const n = String(name || "").toLowerCase();
  for (const [k, g] of [["edge", "E"], ["brave", "B"], ["opera", "O"], ["arc", "A"], ["firefox", "F"], ["safari", "S"], ["orion", "O"], ["chrome", "C"]]) if (n.includes(k)) return g;
  return "•";
}

export default async function devicesPage() {
  const root = el("div");
  let items = [];
  let picked = null;
  const search = el("input", { type: "search", placeholder: "Search device, version, owner…", "aria-label": "Search devices", testid: "devices-search" });
  const status = el("select", { "aria-label": "Status", testid: "devices-status" },
    el("option", { value: "" }, "All devices"), el("option", { value: "active" }, "Active"), el("option", { value: "removed" }, "Removed"));
  const extSel = EXTS.length > 1
    ? el("select", { "aria-label": "Extension", testid: "devices-ext" }, el("option", { value: "" }, "All extensions"), EXTS.map((x) => el("option", { value: x.id }, x.name)))
    : null;
  const totals = el("div");
  // Admins: pick whose devices to see (same setting as the Owner select in the header).
  const userSel = isAdmin()
    ? el("select", { "aria-label": "User", testid: "devices-user" },
      el("option", { value: "all" }, "All users"),
      el("option", { value: "" }, `Me (${state.user.username})`),
      state.users.filter((u) => u.id !== state.user.id).map((u) => el("option", { value: u.id }, u.username)))
    : null;
  const ownerBox = ownerSelect(() => { if (userSel) userSel.value = state.owner; load(); });
  if (userSel) {
    userSel.value = state.owner === "created" ? "all" : state.owner;
    userSel.addEventListener("change", () => {
      state.owner = userSel.value;
      const head = ownerBox && ownerBox.querySelector("select");
      if (head) head.value = state.owner;
      picked = null;
      layout.close();
      load();
    });
  }
  const list = el("div", { class: "item-list", testid: "devices-list" });
  const count = el("span", { class: "hint" });
  const layout = splitLayout({
    rail: [railCard("Find", search, userSel, status, extSel), totals],
    main: [el("div", { class: "list-tools" }, el("strong", null, "Devices"), count), list,
      el("p", { class: "hint list-foot" }, "To add a device, install the extension on it and sign in with your account. Your access allows a limited number of devices per extension: remove ones you no longer use to free a slot.")],
    emptyText: "Pick a device to see its details.",
    testid: "device-detail",
  });

  async function remove(r) {
    if (!(await confirmDialog(`Remove "${r.name || "this device"}"? It is signed out at once and frees a device slot.`, { okLabel: "Remove" }))) return;
    try {
      await del("/devices/" + encodeURIComponent(r.id));
      toast("Device removed.", "ok");
      load();
    } catch (e) { toastError(e); }
  }

  function showDetail(r) {
    picked = r.id;
    markPicked(list, r.id);
    layout.open([
      ...detailHead({ chip: extName(r.ext), title: r.name || "Unnamed device", sub: [r.ownerName, r.version ? "version " + r.version : ""].filter(Boolean).join(" · "), onClose: () => layout.close() }),
      el("div", { class: "d-score" },
        el("span", { class: "device-glyph big", "aria-hidden": "true" }, browserGlyph(r.name)),
        el("div", null, r.revoked ? badge("Removed", "bad") : badge("Active", "ok"),
          el("div", { class: "hint" }, r.revoked ? "Signed out; the slot is free." : `Last seen ${ago(r.lastSeenAt)}`))),
      kvRows([
        ["Extension", extName(r.ext)],
        ["Version", r.version],
        ["Last seen", r.lastSeenAt ? fmtTime(r.lastSeenAt) : "never"],
        ["Added", fmtTime(r.createdAt)],
        ["User", r.ownerName],
        ["Device ID", r.deviceId ? el("span", { class: "mono" }, r.deviceId) : ""],
      ]),
      r.revoked ? null : el("div", { class: "d-actions" }, el("button", { type: "button", class: "btn small danger", testid: "detail-remove", onclick: () => remove(r) }, "Remove device")),
    ], { onClosed: () => { picked = null; markPicked(list, null); } });
  }

  function card(r) {
    const seenRecently = r.lastSeenAt && Date.now() - r.lastSeenAt < DAY;
    const c = el("div", { class: "item-card" + (r.revoked ? " muted-card" : ""), "data-key": r.id, testid: "row", tabindex: "0", role: "button", "aria-label": `${r.name || "Device"} details` },
      el("span", { class: "device-glyph", "aria-hidden": "true" }, browserGlyph(r.name)),
      el("div", { class: "ic-main" },
        el("div", { class: "ic-title" }, el("strong", null, r.name || "Unnamed device"), el("span", { class: "chip" }, extName(r.ext))),
        el("div", { class: "ic-sub ic-sub-flex" },
          r.ownerName ? el("span", { class: "owner-tag", title: "User" }, el("span", { class: "owner-avatar", "aria-hidden": "true" }, r.ownerName[0].toUpperCase()), r.ownerName) : null,
          r.version ? el("span", null, "v" + r.version) : null)),
      el("div", { class: "ic-meta" },
        r.revoked ? badge("Removed", "bad") : badge(seenRecently ? "Active" : "Idle", seenRecently ? "ok" : "warn"),
        el("span", { class: "hint", title: fmtTime(r.lastSeenAt) }, r.lastSeenAt ? ago(r.lastSeenAt) : "never")),
      r.revoked ? el("span") : el("button", { type: "button", class: "icon-btn sm danger", title: "Remove device", "aria-label": "Remove device", testid: "row-revoke", onclick: (e) => { e.stopPropagation(); remove(r); } }, "✕"));
    c.addEventListener("click", () => showDetail(r));
    c.addEventListener("keydown", (e) => { if (e.key === "Enter") showDetail(r); });
    return c;
  }

  function draw() {
    const q = search.value.trim().toLowerCase();
    const rows = items.filter((r) =>
      (!status.value || (status.value === "removed" ? r.revoked : !r.revoked)) &&
      (!extSel || !extSel.value || r.ext === extSel.value) &&
      (!q || [r.name, r.version, r.ownerName, extName(r.ext)].some((v) => String(v || "").toLowerCase().includes(q))));
    count.textContent = `${rows.length} of ${items.length}`;
    list.replaceChildren(...(rows.length ? rows.map(card) : [el("div", { class: "empty card" }, items.length ? "No device matches." : "No devices yet. A device appears here after you sign in to an extension.")]));
    markPicked(list, picked);
  }

  let loadedOnce = false;
  async function load() {
    // First load: skeleton cards. Later (owner change, after Remove): dim the list while it reloads.
    if (!loadedOnce) {
      list.replaceChildren(...skeletonCards(6));
      totals.replaceChildren(el("div", { class: "grid summary-grid" }, skeletonTiles(4)));
    }
    try {
      items = (await (loadedOnce ? refreshing(list, () => get("/devices" + qs({ owner: ownerParam() }))) : get("/devices" + qs({ owner: ownerParam() })))).items || [];
    } catch (e) { toastError(e); items = []; }
    loadedOnce = true;
    const active = items.filter((r) => !r.revoked);
    totals.replaceChildren(railTotals([
      { value: items.length, label: "Devices", note: "all time" },
      { value: active.length, label: "Active", note: "signed in", tone: active.length ? "good" : "" },
      { value: active.filter((r) => r.lastSeenAt && Date.now() - r.lastSeenAt < DAY).length, label: "Seen today", note: "last 24 h" },
      { value: items.length - active.length, label: "Removed", note: "signed out" },
    ], "devices-totals"));
    const still = items.find((r) => r.id === picked);
    if (still) showDetail(still); else if (picked) layout.close();
    draw();
  }

  search.addEventListener("input", draw);
  status.addEventListener("change", draw);
  if (extSel) extSel.addEventListener("change", draw);
  root.append(pageHead("Devices", ownerBox), layout.node);
  await load();
  return root;
}
