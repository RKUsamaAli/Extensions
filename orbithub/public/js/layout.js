// Shared page layout (Proxies, Devices, Activity): a left rail with filters and totals,
// a list of cards in the middle and a details panel on the right that opens when an item
// is picked. Styles: .px-split / .px-rail / .px-detail / .item-card in css/app.css.
import { el } from "./ui.js";

/** Rail card with a small uppercase title. */
export const railCard = (title, ...kids) => el("div", { class: "rail-card" }, title ? el("h3", null, title) : null, ...kids);

/** Totals for the rail: [{ value, label, note, tone }] -> 2-column tiles. */
export function railTotals(tiles, testid = "rail-totals") {
  return el("div", { class: "grid summary-grid", testid },
    tiles.map((t) => el("div", { class: "card stat" + (t.tone ? " " + t.tone : "") }, el("b", null, String(t.value)), el("span", null, t.label), el("small", null, t.note || " "))));
}

/**
 * Split layout. Returns { node, main, detail, open(nodes), close(), isOpen() }.
 * The details panel is hidden until open() is called; ✕ or close() hides it again.
 */
export function splitLayout({ rail, main, emptyText = "Pick an item to see its details.", testid = "detail" }) {
  const detail = el("aside", { class: "px-detail", testid, "aria-label": "Details" });
  const node = el("div", { class: "px-split" }, el("aside", { class: "px-rail", "aria-label": "Filters and totals" }, rail), el("section", { class: "px-main" }, main), detail);
  let onClose = null;
  const close = () => {
    node.classList.remove("has-detail");
    detail.classList.remove("open");
    detail.replaceChildren(el("p", { class: "hint" }, emptyText));
    if (onClose) onClose();
  };
  const open = (nodes, { onClosed } = {}) => {
    onClose = onClosed || null;
    node.classList.add("has-detail");
    detail.classList.add("open");
    detail.replaceChildren(...[].concat(nodes).filter(Boolean));
  };
  close();
  return { node, main, detail, open, close, isOpen: () => node.classList.contains("has-detail") };
}

/** Header of a details panel: optional chip, title, a line under it and ✕. */
export function detailHead({ chip, title, sub, onClose, testid = "detail-title" }) {
  return [
    el("div", { class: "d-head" },
      el("div", { class: "d-title" }, chip ? el("span", { class: "chip" }, chip) : null, el("h2", { testid }, title)),
      el("button", { type: "button", class: "icon-btn sm", "aria-label": "Close details", title: "Close", testid: "detail-close", onclick: onClose }, "✕")),
    sub ? el("div", { class: "mono hint d-server" }, sub) : null,
  ];
}

/** Key / value rows; empty values are left out. */
export function kvRows(pairs) {
  return el("div", { class: "d-rows" }, pairs.filter(([, v]) => v !== null && v !== undefined && v !== "").map(([k, v]) =>
    el("div", { class: "d-row" }, el("span", { class: "hint" }, k), typeof v === "string" ? el("span", null, v) : v)));
}

/** "Today", "Yesterday", or a date, for a timestamp. */
export function dayLabel(t, now = Date.now()) {
  const d = new Date(t);
  const start = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((start(new Date(now)) - start(d)) / 86400000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  return d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short", year: d.getFullYear() === new Date(now).getFullYear() ? undefined : "numeric" });
}

/** Items (newest first) -> [{ label, items }] by day. */
export function groupByDay(items, getT) {
  const out = [];
  for (const it of items) {
    const label = dayLabel(getT(it));
    if (!out.length || out[out.length - 1].label !== label) out.push({ label, items: [] });
    out[out.length - 1].items.push(it);
  }
  return out;
}

/** Marks the picked card in a list (cards carry data-key). */
export function markPicked(list, key) {
  list.querySelectorAll(".item-card").forEach((c) => c.classList.toggle("selected", c.dataset.key === key));
}
