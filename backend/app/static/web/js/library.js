// Centre column: filter toolbar, bulk actions and the bookmark cards.
import { ai, tagBookmarks } from "./ai.js";
import { favTile, openBookmark, tagChip } from "./bm.js";
import { bookmarkDialog, boardDialog, confirmBox, fileDialog, moveDialog, searchHelp, smartDialog } from "./dialogs.js";
import { KIND_LABEL, fileUrl, fmtSize } from "./files.js";
import { openDiscover } from "./discover.js";
import { openImporter } from "./importer.js";
import { dnd } from "./sidebar.js";
import { canEdit, removeBookmarks, removeFromBoard, saveBookmark, state, usageOf } from "./state.js";
import { domainOf, fmtDate, h, hueOf, icon, looksLikeUrl, toast } from "./utils.js";
import { CARD_MIN, GAPS, SORT_LABELS, hiddenCount, resetFilters, setView, toggleTag, view, visibleBookmarks } from "./view.js";

let els = {};
let shownIds = [];

export function initLibrary(root) {
  const filter = h("input", { placeholder: "Search or filter:  tag:python  is:fav  after:7d   ( / )", autocomplete: "off", oninput: (e) => setView({ q: e.target.value }) });
  const status = h("select", { onchange: (e) => setView({ status: e.target.value }) },
    h("option", { value: "" }, "All statuses"),
    ...["unread", "reading", "read", "archived", "dead"].map((s) => h("option", { value: s }, s === "dead" ? "Dead link" : s[0].toUpperCase() + s.slice(1))));
  const sort = h("select", { onchange: (e) => setView({ sort: e.target.value }) },
    Object.entries(SORT_LABELS).map(([k, v]) => h("option", { value: k }, v)));
  const gridBtn = h("button", { type: "button", title: "Cards", onclick: () => setView({ layout: "grid" }) }, icon("grid"));
  const listBtn = h("button", { type: "button", title: "List", onclick: () => setView({ layout: "list" }) }, icon("list"));
  const selectBtn = h("button", { class: "btn", type: "button", onclick: () => toggleSelectMode() }, icon("select"), "Select");
  const results = h("div", {});
  const slider = (label, key, left, right) => {
    const input = h("input", { type: "range", min: "1", max: "5", step: "1", value: String(view[key]), "aria-label": label, oninput: (e) => setView({ [key]: Number(e.target.value) }) });
    return h("label", { class: "view-opt" }, h("span", {}, label), input, h("span", { class: "view-ends muted" }, h("span", {}, left), h("span", {}, right)));
  };
  const hideBox = h("input", { type: "checkbox", checked: view.hideUntagged, onchange: (e) => setView({ hideUntagged: e.target.checked }) });
  const panel = h("div", { class: "view-panel hidden" },
    slider("Card size", "cardSize", "Small", "Large"),
    slider("Spacing", "gap", "Tight", "Airy"),
    h("label", { class: "check" }, h("input", { type: "checkbox", checked: view.catColors, onchange: (e) => setView({ catColors: e.target.checked }) }), "Colour outline per category"),
    h("label", { class: "check" }, hideBox, "Hide bookmarks without a category and tag"),
    h("button", { class: "btn sm", type: "button", onclick: () => { setView({ cardSize: 3, gap: 3 }); panel.querySelectorAll("input").forEach((i) => (i.value = "3")); } }, "Reset"));
  const viewBtn = h("button", { class: "icon-btn", type: "button", title: "View options: card size and spacing", onclick: (e) => { e.stopPropagation(); panel.classList.toggle("hidden"); } }, icon("settings"));
  const viewMenu = h("div", { class: "view-menu" }, viewBtn, panel);
  document.addEventListener("click", (e) => { if (!viewMenu.contains(e.target)) panel.classList.add("hidden"); });

  root.replaceChildren(
    h("div", { class: "toolbar" },
      h("div", { class: "filter" }, icon("search"), filter, h("button", { class: "icon-btn", type: "button", title: "Search help", onclick: searchHelp }, "?")), status, sort,
      h("div", { class: "seg" }, gridBtn, listBtn),
      viewMenu),
    h("div", { class: "actions-row" },
      h("button", { class: "btn primary", type: "button", onclick: () => bookmarkDialog() }, icon("plus"), "New bookmark"),
      h("button", { class: "btn", type: "button", onclick: () => bookmarkDialog({ kind: "note" }) }, icon("edit"), "Note"),
      h("button", { class: "btn", type: "button", onclick: () => fileDialog() }, icon("upload"), "File"),
      h("button", { class: "btn", type: "button", title: "Website suggestions based on your bookmarks", onclick: () => openDiscover() }, icon("globe"), "Discover"),
      selectBtn,
      h("button", { class: "btn", type: "button", onclick: () => openImporter() }, icon("upload"), "Import")),
    results);
  // Drag a link or address from the browser (address bar, another page) onto the library to start a new bookmark.
  const droppedUrl = (dt) => {
    const raw = (dt.getData("text/uri-list") || dt.getData("text/plain") || "").split("\n").find((l) => l.trim() && !l.startsWith("#")) || "";
    return looksLikeUrl(raw);
  };
  const external = (e) => !dnd.ids.length && [...(e.dataTransfer?.types || [])].some((t) => t === "text/uri-list" || t === "text/plain");
  root.addEventListener("dragover", (e) => { if (external(e)) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; root.classList.add("drop-url"); } });
  root.addEventListener("dragleave", (e) => { if (!root.contains(e.relatedTarget)) root.classList.remove("drop-url"); });
  root.addEventListener("drop", (e) => {
    root.classList.remove("drop-url");
    if (!external(e)) return;
    e.preventDefault();
    const url = droppedUrl(e.dataTransfer);
    if (url) bookmarkDialog({ url }); else toast("That does not look like a web address.", "error");
  });
  els = { filter, status, sort, gridBtn, listBtn, selectBtn, results, hideBox };
  renderLibrary();
}

function toggleSelectMode() {
  view.selectMode = !view.selectMode;
  if (!view.selectMode) view.picked.clear();
  setView({});
}

export function renderLibrary() {
  if (!els.results) return;
  // keep controls in sync with the view state without recreating them (keeps focus while typing)
  if (document.activeElement !== els.filter) els.filter.value = view.q;
  els.status.value = view.status;
  els.sort.value = view.sort;
  els.hideBox.checked = view.hideUntagged;
  els.gridBtn.classList.toggle("active", view.layout === "grid");
  els.listBtn.classList.toggle("active", view.layout === "list");
  els.selectBtn.classList.toggle("active", view.selectMode);
  els.results.style.setProperty("--card-min", CARD_MIN[view.cardSize] + "px");
  els.results.style.setProperty("--gap", GAPS[view.gap] + "px");

  const rows = visibleBookmarks();
  shownIds = rows.map((b) => b.id);
  const page = rows.slice(0, view.limit);

  const summary = h("div", { class: "summary" },
    h("span", {}, `${rows.length} bookmark${rows.length === 1 ? "" : "s"}`),
    [...view.tags].map((t) => h("span", {}, tagChip(t, () => toggleTag(t), true))),
    view.q.trim() ? h("button", { class: "btn sm", type: "button", onclick: () => smartDialog({ query: view.q.trim() }) }, icon("plus", 12), "Save as smart list") : null,
    view.tags.size || view.status || view.q ? h("button", { class: "btn sm", type: "button", onclick: resetFilters }, icon("x", 12), "Clear filters") : null,
    view.hideUntagged ? h("button", { class: "btn sm", type: "button", title: "Bookmarks with no category and no tag are hidden. Click to show them again.", onclick: () => setView({ hideUntagged: false }) }, icon("x", 12), `${hiddenCount()} hidden (no category, no tag)`) : null);

  const out = [summary];
  if (view.selectMode) out.push(bulkBar(rows));
  if (!rows.length) {
    out.push(h("div", { class: "empty" },
      icon("book", 36),
      h("strong", {}, state.bookmarks.size ? "Nothing matches these filters" : "No bookmarks yet"),
      h("span", {}, state.bookmarks.size ? "Try a different filter or clear the search." : "Add one with “New bookmark”, press Ctrl+K and paste a URL, or import your browser bookmarks.")));
  } else {
    out.push(h("div", { class: view.layout === "list" ? "list" : "grid" }, page.map(cardEl)));
    if (rows.length > page.length) out.push(h("button", { class: "btn more", type: "button", onclick: () => { view.limit += 240; renderLibrary(); } }, `Show more (${rows.length - page.length})`));
  }
  els.results.replaceChildren(...out);
}

function bulkBar(rows) {
  const ids = [...view.picked];
  const n = ids.length;
  const allPicked = rows.length > 0 && rows.every((b) => view.picked.has(b.id));
  const editable = ids.filter((id) => canEdit(state.bookmarks.get(id)));
  return h("div", { class: "bulkbar" },
    h("strong", {}, `${n} selected`),
    h("button", { class: "btn sm", type: "button", onclick: () => {
      allPicked ? view.picked.clear() : rows.forEach((b) => view.picked.add(b.id));
      renderLibrary();
    } }, allPicked ? "Deselect all" : "Select all"),
    h("span", { class: "grow" }),
    h("button", { class: "btn sm", type: "button", disabled: !editable.length, onclick: async () => { await moveDialog(editable); renderLibrary(); } }, "Move to…"),
    h("button", { class: "btn sm", type: "button", disabled: !n, onclick: async () => { await boardDialog({ ids }); } }, "New collection"),
    ai.enabled ? h("button", { class: "btn sm", type: "button", disabled: !editable.length, onclick: async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      await tagBookmarks(editable, (done, total) => { btn.textContent = `Tagging ${done + 1}/${total}…`; });
      renderLibrary();
    } }, "AI tags") : null,
    view.mode === "board" ? h("button", { class: "btn sm", type: "button", disabled: !editable.length, onclick: () => { removeFromBoard(editable, view.board); view.picked.clear(); } }, "Remove from collection") : null,
    h("button", { class: "btn sm danger", type: "button", disabled: !editable.length, onclick: async () => {
      if (await confirmBox("Delete bookmarks", `${editable.length} bookmark${editable.length === 1 ? "" : "s"} will be deleted.`)) { removeBookmarks(editable); view.picked.clear(); toast("Deleted"); }
    } }, "Delete"));
}

/** Large preview on top of a card (grid layout): the cached page image, or a coloured tile with the favicon. */
function previewEl(b) {
  const link = (b.kind || "link") === "link";
  const src = b.kind === "image" && b.file_name ? fileUrl(b.id) : b.preview_at > 0 ? `/ui/bookmarks/${b.id}/preview?v=${b.preview_at}` : "";
  const domain = link ? domainOf(b.url) : b.kind || "note";
  const box = h("div", { class: "card-preview", style: { "--h": hueOf(domain || b.title || "x") } });
  const placeholder = () => box.replaceChildren(...[h("div", { class: "preview-fallback" }, favTile(b, true)), formats(), descOverlay()].filter(Boolean));
  // The description is hidden until the card is hovered: it then covers the preview.
  const descOverlay = () => (link && b.description ? h("div", { class: "preview-desc" }, b.description) : null);
  const formats = () => (b.archived_at || b.kind === "pdf" || b.scope === "global" ? h("span", { class: "formats" },
    b.archived_at ? h("span", { title: "Readable copy saved" }, icon("book", 14)) : null,
    b.kind === "pdf" ? h("span", { title: "PDF" }, icon("file", 14)) : null,
    b.scope === "global" ? h("span", { title: "Global" }, icon("globe", 14)) : null) : null);
  if (src) {
    const img = h("img", { class: "cover", src, alt: "", loading: "lazy", onerror: placeholder });
    box.append(img);
    box.append(...[formats(), descOverlay()].filter(Boolean));
  } else placeholder();
  return box;
}

function cardSubtitle(b) {
  if (b.kind === "note") return "Note";
  if (b.kind === "image" || b.kind === "pdf") return `${KIND_LABEL[b.kind]}${b.file_size ? " · " + fmtSize(b.file_size) : ""}`;
  return b.url.replace(/^https?:\/\/(www\.)?/, "");
}

function cardEl(b) {
  const picked = view.picked.has(b.id);
  const usage = usageOf(b.id);
  const catName = state.categories.get(b.collection_id)?.name;
  const editable = canEdit(b);
  const star = h("button", { class: "icon-btn" + (b.starred ? " on" : ""), type: "button", title: "Star", disabled: !editable,
    onclick: (e) => { e.stopPropagation(); saveBookmark({ starred: !b.starred }, b); } }, icon("star"));
  const pin = h("button", { class: "icon-btn pin" + (b.pinned ? " on" : ""), type: "button", title: "Pin to top", disabled: !editable,
    onclick: (e) => { e.stopPropagation(); saveBookmark({ pinned: !b.pinned }, b); } }, icon("pin"));
  const tags = (b.tags || []).slice(0, 4);

  const grid = view.layout !== "list";
  const outline = view.catColors && catName;
  const card = h("div", { class: "card" + (outline ? " cat-outline" : "") + (view.selected === b.id ? " sel" : "") + (picked ? " picked" : ""), draggable: true, title: grid ? b.title || b.url : undefined, dataset: { id: b.id } },
    grid ? h("div", { class: "pv-wrap" }, previewEl(b),
      h("div", { class: "pv-acts" }, view.selectMode ? h("input", { class: "pickbox", type: "checkbox", checked: picked, tabindex: "-1" }) : [pin, star]),
      h("div", { class: "pv-info" },
        h("div", { class: "card-title", title: b.title }, b.status === "unread" ? h("span", { class: "unread-dot", style: { display: "inline-block", marginRight: "6px", verticalAlign: "middle" } }) : null, b.title || b.url),
        tags.length ? h("div", { class: "card-tags" }, tags.map((t) => tagChip(t, (e) => { e.stopPropagation(); toggleTag(t); }, view.tags.has(t))), b.tags.length > 4 ? h("span", { class: "pv-more" }, `+${b.tags.length - 4}`) : null) : null))
    : [previewEl(b),
    h("div", { class: "card-head" },
      favTile(b),
      h("div", { class: "grow" },
        h("div", { class: "card-title", title: b.title }, b.status === "unread" ? h("span", { class: "unread-dot", style: { display: "inline-block", marginRight: "6px", verticalAlign: "middle" } }) : null, b.title || b.url),
        h("div", { class: "card-domain ellipsis" }, cardSubtitle(b))),
      view.selectMode ? h("input", { class: "pickbox", type: "checkbox", checked: picked, tabindex: "-1" }) : h("span", { style: { display: "flex" } }, pin, star))],
    b.kind === "note" ? (b.notes ? h("div", { class: "card-desc" }, b.notes.slice(0, 240)) : null) : null,
    !grid && tags.length ? h("div", { class: "card-tags" }, tags.map((t) => tagChip(t, (e) => { e.stopPropagation(); toggleTag(t); }, view.tags.has(t))), b.tags.length > 4 ? h("span", { class: "muted" }, `+${b.tags.length - 4}`) : null) : null,
    h("div", { class: "card-foot" },
      catName ? h("span", { class: "ellipsis", style: { maxWidth: "90px" }, title: catName }, icon("folder", 12), " ", catName) : null,
      b.scope === "global" ? h("span", { title: "Global" }, icon("globe", 12)) : null,
      b.archived_at ? h("span", { title: "Readable copy saved" }, icon("book", 12)) : null,
      h("span", {}, fmtDate(b.created_at)),
      usage.count ? h("span", { title: "Times opened" }, `${usage.count}×`) : null,
      h("span", { class: "acts" },
        h("button", { class: "btn sm", type: "button", title: "Open", onclick: (e) => { e.stopPropagation(); openBookmark(b) || toast("This link type cannot be opened from the web app", "error"); } }, icon("link", 13)),
        editable ? h("button", { class: "btn sm", type: "button", onclick: (e) => { e.stopPropagation(); bookmarkDialog({ existing: b }); } }, "Edit") : null,
        editable ? h("button", { class: "btn sm", type: "button", onclick: (e) => { e.stopPropagation(); moveDialog([b.id]); } }, "Move") : null,
        editable ? h("button", { class: "btn sm danger", type: "button", onclick: async (e) => {
          e.stopPropagation();
          if (await confirmBox("Delete bookmark", `"${b.title || b.url}" will be deleted.`)) removeBookmarks([b.id]);
        } }, "Delete") : null)));

  card.addEventListener("click", (e) => {
    if (view.selectMode) {
      if (e.shiftKey && view.lastPicked && shownIds.includes(view.lastPicked)) {
        const a = shownIds.indexOf(view.lastPicked), z = shownIds.indexOf(b.id);
        for (const id of shownIds.slice(Math.min(a, z), Math.max(a, z) + 1)) view.picked.add(id);
      } else {
        picked ? view.picked.delete(b.id) : view.picked.add(b.id);
      }
      view.lastPicked = b.id;
      renderLibrary();
      return;
    }
    if (e.metaKey || e.ctrlKey) { view.selectMode = true; view.picked.add(b.id); view.lastPicked = b.id; setView({}); return; }
    setView({ selected: b.id, detail: true });
  });
  card.addEventListener("dblclick", () => { if (!view.selectMode) openBookmark(b); });
  card.addEventListener("dragstart", (e) => {
    dnd.ids = view.picked.has(b.id) && view.picked.size ? [...view.picked] : [b.id];
    e.dataTransfer.setData("text/plain", b.url);
    e.dataTransfer.effectAllowed = "move";
    card.classList.add("dragging");
  });
  card.addEventListener("dragend", () => { card.classList.remove("dragging"); setTimeout(() => (dnd.ids = []), 50); });
  if (outline) card.style.setProperty("--cat", `hsl(${hueOf(catName)} 65% 55%)`);
  return card;
}
