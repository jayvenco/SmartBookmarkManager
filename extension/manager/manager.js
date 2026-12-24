import { createChipInput } from "../lib/chips.js";
import { getConfig } from "../lib/config.js";
import { prunePreviews, previewUrl } from "../lib/previews.js";
import {
  allTags, canEdit, deleteBookmark, deleteCollection, domainOf, flattenCollections, listBookmarks,
  listCollections, findByUrl, recordOpen, requestSync, saveBookmark, saveCollection, toUrl, usageMap,
} from "../lib/store.js";

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  for (const k of kids.flat()) if (k != null) e.append(k);
  return e;
};

const state = { layout: localStorage.getItem("sbm.layout") === "cards" ? "cards" : "tiles", q: "", view: "all", collection: null, tags: new Set(), sort: "recent" };
let data = { bookmarks: [], collections: [], usage: new Map(), user: null };

// ---------- data ----------
async function load() {
  const [bookmarks, collections, usage, cfg] = await Promise.all([listBookmarks(), listCollections(), usageMap(), getConfig()]);
  data = { bookmarks, collections, usage, user: cfg.user || null };
  prunePreviews(bookmarks);
  render();
}

function descendantIds(id) {
  const ids = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const c of data.collections) if (c.parent_id && ids.has(c.parent_id) && !ids.has(c.id)) { ids.add(c.id); grew = true; }
  }
  return ids;
}

function matchesView(b) {
  switch (state.view) {
    case "unread": return b.status === "unread";
    case "archived": return b.status === "archived";
    case "global": return b.scope === "global";
    case "uncategorized": return !b.collection_id && b.status !== "archived";
    case "collection": return descendantIds(state.collection).has(b.collection_id) && b.status !== "archived";
    default: return b.status !== "archived";
  }
}

function visibleBookmarks() {
  const terms = state.q.toLowerCase().split(/\s+/).filter(Boolean);
  const rows = data.bookmarks.filter((b) => {
    if (!matchesView(b)) return false;
    for (const t of state.tags) if (!(b.tags || []).includes(t)) return false;
    if (!terms.length) return true;
    const hay = `${b.title} ${b.url} ${b.notes} ${b.description} ${(b.tags || []).join(" ")}`.toLowerCase();
    return terms.every((t) => hay.includes(t));
  });
  const u = (b) => data.usage.get(b.id) || { count: 0, last: 0 };
  const sorters = {
    recent: (a, b) => b.created_at - a.created_at,
    title: (a, b) => (a.title || a.url).localeCompare(b.title || b.url),
    used: (a, b) => u(b).count - u(a).count || b.created_at - a.created_at,
    opened: (a, b) => u(b).last - u(a).last,
  };
  return rows.sort(sorters[state.sort]);
}

// ---------- rendering ----------
function navItem(label, count, active, onClick, extra) {
  const btn = el("button", { className: "item" + (active ? " active" : ""), type: "button" }, el("span", {}, label), el("span", { className: "count" }, extra || "", count != null ? String(count) : ""));
  btn.addEventListener("click", onClick);
  return btn;
}

function setView(view, collection = null) {
  state.view = view;
  state.collection = collection;
  render();
}

function render() {
  const bms = data.bookmarks;
  const smart = $("smart");
  smart.replaceChildren(
    navItem("All bookmarks", bms.filter((b) => b.status !== "archived").length, state.view === "all", () => setView("all")),
    navItem("Unread", bms.filter((b) => b.status === "unread").length, state.view === "unread", () => setView("unread")),
    navItem("Global", bms.filter((b) => b.scope === "global").length, state.view === "global", () => setView("global")),
    navItem("Uncategorized", bms.filter((b) => !b.collection_id && b.status !== "archived").length, state.view === "uncategorized", () => setView("uncategorized")),
    navItem("Archived", bms.filter((b) => b.status === "archived").length, state.view === "archived", () => setView("archived"))
  );

  const cols = $("collections");
  const editable = (c) => c.scope !== "global" || data.user?.role === "admin" || c.owner_id === data.user?.id;
  cols.replaceChildren(
    ...flattenCollections(data.collections).map((c) => {
      const count = bms.filter((b) => b.collection_id === c.id && b.status !== "archived").length;
      const btn = navItem(
        "  ".repeat(c.depth) + c.name + (c.scope === "global" ? " 🌐" : ""),
        count,
        state.view === "collection" && state.collection === c.id,
        () => setView("collection", c.id)
      );
      btn.addEventListener("dblclick", () => openCollectionDialog(c));
      btn.title = "Double-click to rename, move or delete. Drag onto another category to make it a subcategory.";
      if (editable(c)) {
        btn.draggable = true;
        btn.addEventListener("dragstart", (e) => {
          dragCategory = c.id;
          e.dataTransfer.setData("application/x-sbm-category", c.id);
          if (canMoveCategory(c.id, null)) $("cat-head").classList.add("armed");
        });
        btn.addEventListener("dragend", endCategoryDrag);
      }
      categoryDropTarget(btn, c.id);
      return btn;
    })
  );

  const tagBox = $("tags");
  tagBox.replaceChildren(
    ...allTags(bms).map(([tag, count]) => navItem("#" + tag, count, state.tags.has(tag), () => toggleTag(tag)))
  );
  $("clear-tags").classList.toggle("hidden", state.tags.size === 0);

  renderList();
}

// ---------- drag a category onto another one ----------
let dragCategory = null;

/** May category `id` become a child of `parentId` (null = top level)? Never below itself. */
function canMoveCategory(id, parentId) {
  const c = data.collections.find((x) => x.id === id);
  return !!c && (c.parent_id || null) !== parentId && !(parentId && descendantIds(id).has(parentId));
}

function endCategoryDrag() {
  dragCategory = null;
  $("cat-head").classList.remove("armed", "drop");
}

function categoryDropTarget(node, parentId) {
  const accepts = () => !!dragCategory && canMoveCategory(dragCategory, parentId);
  node.addEventListener("dragover", (e) => { if (accepts()) { e.preventDefault(); node.classList.add("drop"); } });
  node.addEventListener("dragleave", () => node.classList.remove("drop"));
  node.addEventListener("drop", async (e) => {
    e.preventDefault();
    node.classList.remove("drop");
    if (!accepts()) return;
    const moved = data.collections.find((c) => c.id === dragCategory);
    endCategoryDrag();
    await saveCollection({ parent_id: parentId }, moved);
    load();
  });
}

function toggleTag(tag) {
  state.tags.has(tag) ? state.tags.delete(tag) : state.tags.add(tag);
  render();
}

function hueOf(text) {
  let n = 0;
  for (const ch of String(text)) n = (n * 31 + ch.codePointAt(0)) >>> 0;
  return n % 360;
}

/** Square-ish preview on top of a card: the page image, or a coloured tile with the favicon or first letter. */
function preview(b, domain) {
  const box = el("div", { className: "preview" });
  box.style.setProperty("--h", hueOf(domain));
  const tile = () => {
    box.replaceChildren(el("div", { className: "tile" }, b.favicon ? Object.assign(el("img", { alt: "", src: b.favicon }), { onerror: function () { this.replaceWith(domain.slice(0, 1).toUpperCase()); } }) : domain.replace(/^www\./, "").slice(0, 1).toUpperCase()));
  };
  previewUrl(b).then((u) => { if (u && box.isConnected !== false) { const img = el("img", { alt: "", src: u }); img.addEventListener("error", tile); box.replaceChildren(img); } });
  if (b.image && /^https?:/i.test(b.image)) {
    const img = el("img", { alt: "", loading: "lazy", referrerPolicy: "no-referrer", src: b.image });
    img.addEventListener("error", tile);
    box.append(img);
  } else tile();
  box.addEventListener("click", () => openBookmark(b));
  return box;
}

/** Speed-dial tile: a square picture and the name below it. */
function tileEl(b, colName) {
  const domain = domainOf(b.url) || b.url;
  const catName = b.collection_id ? colName.get(b.collection_id) : "";
  const pic = preview(b, domain);
  const edit = el("button", { className: "edit", type: "button", title: "Edit" }, "✎");
  edit.addEventListener("click", (e) => { e.stopPropagation(); openEditDialog(b); });
  const li = el("li", { className: `tile-item ${b.status}`, title: `${b.title || ""}\n${b.url}`.trim() }, pic, edit, el("div", { className: "label" }, b.title || domain));
  li.style.setProperty("--cat", catName ? `hsl(${hueOf(catName)} 65% 55%)` : "var(--border)");
  li.querySelector(".label").addEventListener("click", () => openBookmark(b));
  return li;
}

function renderList() {
  const rows = visibleBookmarks();
  const colName = new Map(data.collections.map((c) => [c.id, c.name]));
  $("summary").textContent = `${rows.length} bookmark${rows.length === 1 ? "" : "s"}` + (state.tags.size ? ` · tags: ${[...state.tags].join(" + ")}` : "");
  $("empty").classList.toggle("hidden", rows.length > 0);
  $("empty").textContent = data.bookmarks.length ? "No bookmarks match these filters." : "No bookmarks yet. Use “New bookmark”, or press Alt+Shift+B on any page.";

  $("list").className = state.layout;
  if (state.layout === "tiles") {
    $("list").replaceChildren(...rows.slice(0, 500).map((b) => tileEl(b, colName)));
    return;
  }
  $("list").replaceChildren(
    ...rows.slice(0, 500).map((b) => {
      const usage = data.usage.get(b.id);
      const title = el("button", { className: "title", type: "button", title: b.url }, b.title || b.url);
      title.addEventListener("click", () => openBookmark(b));
      const sub = el(
        "div",
        { className: "sub" },
        el("span", {}, domainOf(b.url) || b.url),
        b.collection_id && colName.get(b.collection_id) ? el("span", {}, "📁 " + colName.get(b.collection_id)) : null,
        ...(b.tags || []).map((t) => {
          const chip = el("button", { className: "chip small" + (state.tags.has(t) ? " on" : ""), type: "button" }, "#" + t);
          chip.addEventListener("click", () => toggleTag(t));
          return chip;
        })
      );
      const edit = el("button", { className: "ghost", type: "button" }, "Edit");
      edit.addEventListener("click", () => openEditDialog(b));
      const side = el(
        "div",
        { className: "side" },
        b.scope === "global" ? el("span", { className: "badge" }, "global") : null,
        usage?.count ? el("span", {}, `${usage.count}× opened`) : null,
        edit
      );
      const domain = domainOf(b.url) || b.url;
      const catName = b.collection_id ? colName.get(b.collection_id) : "";
      const card = el("li", { className: `row ${b.status}` + (catName ? " categorized" : "") }, preview(b, domain), el("div", { className: "body" }, title, sub, side));
      card.style.setProperty("--cat", catName ? `hsl(${hueOf(catName)} 65% 55%)` : "var(--border)");
      return card;
    })
  );
}

async function openBookmark(b) {
  await recordOpen(b.id);
  if (b.status === "unread" && (await canEdit(b))) await saveBookmark({ status: "read" }, b);
  chrome.tabs.create({ url: b.url });
  data.usage = await usageMap();
  load();
}

// ---------- bookmark dialog ----------
let editing = null;
let editChips = null;

const NEW_CATEGORY = "__new__";

function fillCollectionSelect(select, selected, excludeId, allowNew = false) {
  select.replaceChildren(new Option("— None —", ""));
  const banned = excludeId ? descendantIds(excludeId) : new Set();
  for (const c of flattenCollections(data.collections)) {
    if (!banned.has(c.id)) select.append(new Option("  ".repeat(c.depth) + c.name, c.id));
  }
  if (allowNew) select.append(new Option("+ New category…", NEW_CATEGORY));
  select.value = selected || "";
}

/** Edit `b`, or create a new bookmark when `b` is null (`preset`: url and title of a dropped link). */
async function openEditDialog(b, preset = {}) {
  editing = b;
  const writable = b ? await canEdit(b) : true;
  b = b || { title: preset.title || "", url: preset.url || "", status: "unread", tags: [], collection_id: state.view === "collection" ? state.collection : null };
  $("e-title").value = b.title;
  $("e-url").value = b.url;
  $("e-notes").value = b.notes || "";
  $("e-status").value = b.status;
  $("e-error").textContent = "";
  $("e-tags").replaceChildren();
  editChips = createChipInput($("e-tags"), { suggestions: allTags(data.bookmarks).map(([t]) => t) });
  editChips.set(b.tags || []);
  fillCollectionSelect($("e-collection"), b.collection_id, null, true);
  $("e-new-collection").value = "";
  $("e-new-collection").classList.add("hidden");
  const isOwner = data.user && (!editing || b.owner_id === data.user.id);
  $("e-global-row").classList.toggle("hidden", !(data.user?.role === "admin" && isOwner));
  $("e-global").checked = b.scope === "global";
  for (const e of $("edit-form").querySelectorAll("input, select, textarea, #e-save, #e-delete")) e.disabled = !writable;
  $("edit-title").textContent = !editing ? "New bookmark" : writable ? "Edit bookmark" : "Global bookmark (read-only)";
  $("e-delete").classList.toggle("hidden", !editing);
  $("edit").showModal();
}

$("e-collection").addEventListener("change", (e) => {
  const isNew = e.target.value === NEW_CATEGORY;
  $("e-new-collection").classList.toggle("hidden", !isNew);
  if (isNew) $("e-new-collection").focus();
});

$("edit-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    // An untouched address is kept as stored (it may use a scheme that cannot be typed here).
    const typed = $("e-url").value.trim();
    const url = editing && typed === editing.url ? typed : toUrl(typed);
    if (!url) {
      $("e-error").textContent = "Enter a web address, such as https://example.com.";
      return;
    }
    const duplicate = editing ? null : await findByUrl(url);
    if (duplicate) {
      $("edit").close();
      await openEditDialog(duplicate);
      $("e-error").textContent = "Already bookmarked. You are now editing that one.";
      return;
    }
    let collectionId = $("e-collection").value || null;
    if (collectionId === NEW_CATEGORY) {
      const name = $("e-new-collection").value.trim();
      collectionId = name ? (await saveCollection({ name })).id : null;
    }
    const fields = {
      title: $("e-title").value.trim() || domainOf(url) || url,
      url,
      tags: editChips.get(),
      collection_id: collectionId,
      status: $("e-status").value,
      notes: $("e-notes").value.trim(),
    };
    if (!$("e-global-row").classList.contains("hidden")) fields.scope = $("e-global").checked ? "global" : "private";
    await saveBookmark(fields, editing);
    $("edit").close();
    load();
  } catch (ex) {
    $("e-error").textContent = String(ex.message || ex);
  }
});
$("e-cancel").addEventListener("click", () => $("edit").close());
$("e-delete").addEventListener("click", async () => {
  if (!confirm("Delete this bookmark?")) return;
  await deleteBookmark(editing);
  $("edit").close();
  load();
});

// ---------- add ----------
$("new-bookmark").addEventListener("click", () => openEditDialog(null));

// Drop a link from another tab or window onto the page to add it.
let ownDrag = false; // tiles and images dragged within this page are not new links
document.addEventListener("dragstart", () => { ownDrag = true; });
document.addEventListener("dragend", () => { ownDrag = false; });
const isLinkDrag = (e) => !ownDrag && !$("edit").open && !$("coll-dialog").open && e.dataTransfer.types.includes("text/uri-list");
document.addEventListener("dragover", (e) => { if (isLinkDrag(e)) e.preventDefault(); });
document.addEventListener("drop", (e) => {
  if (!isLinkDrag(e)) return;
  e.preventDefault();
  const url = e.dataTransfer.getData("text/uri-list").split(/\r?\n/).find((line) => line && !line.startsWith("#"));
  if (!url) return;
  const html = e.dataTransfer.getData("text/html");
  const title = html ? new DOMParser().parseFromString(html, "text/html").querySelector("a")?.textContent.trim() : "";
  openEditDialog(null, { url, title: title && title !== url ? title : "" });
});

// ---------- collection dialog ----------
let editingCollection = null;

function openCollectionDialog(c = null) {
  editingCollection = c;
  $("coll-title").textContent = c ? "Edit category" : "New category";
  $("c-name").value = c?.name || "";
  fillCollectionSelect($("c-parent"), c?.parent_id, c?.id);
  $("c-delete").classList.toggle("hidden", !c);
  const mayPublish = data.user?.role === "admin" && (!c || c.owner_id === data.user.id);
  $("c-global-row").classList.toggle("hidden", !mayPublish);
  $("c-global").checked = c?.scope === "global";
  const readOnly = c && c.scope === "global" && !(data.user?.role === "admin" || c.owner_id === data.user?.id);
  for (const e of $("coll-form").querySelectorAll("input, select, #c-save, #c-delete")) e.disabled = !!readOnly;
  $("coll-dialog").showModal();
}

$("add-collection").addEventListener("click", () => openCollectionDialog());
categoryDropTarget($("cat-head"), null);
$("coll-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const fields = { name: $("c-name").value.trim(), parent_id: $("c-parent").value || null };
  if (!$("c-global-row").classList.contains("hidden")) fields.scope = $("c-global").checked ? "global" : "private";
  await saveCollection(fields, editingCollection);
  $("coll-dialog").close();
  load();
});
$("c-cancel").addEventListener("click", () => $("coll-dialog").close());
$("c-delete").addEventListener("click", async () => {
  if (!confirm("Delete this category? Its bookmarks move up one level.")) return;
  await deleteCollection(editingCollection);
  if (state.collection === editingCollection.id) setView("all");
  $("coll-dialog").close();
  load();
});

// ---------- header + misc ----------
const applySide = () => document.querySelector(".layout").classList.toggle("no-side", localStorage.getItem("sbm.hideSide") === "1");
applySide();
$("toggle-side").addEventListener("click", () => {
  localStorage.setItem("sbm.hideSide", localStorage.getItem("sbm.hideSide") === "1" ? "0" : "1");
  applySide();
});

for (const btn of document.querySelectorAll("#layout button")) {
  btn.classList.toggle("on", btn.dataset.layout === state.layout);
  btn.addEventListener("click", () => {
    state.layout = btn.dataset.layout;
    localStorage.setItem("sbm.layout", state.layout);
    for (const x of document.querySelectorAll("#layout button")) x.classList.toggle("on", x === btn);
    renderList();
  });
}
$("search").addEventListener("input", (e) => { state.q = e.target.value; renderList(); });
$("sort").addEventListener("change", (e) => { state.sort = e.target.value; renderList(); });
$("clear-tags").addEventListener("click", () => { state.tags.clear(); render(); });
$("options").addEventListener("click", () => chrome.runtime.openOptionsPage());
$("sync").addEventListener("click", async () => {
  $("sync-status").textContent = "Syncing…";
  await chrome.runtime.sendMessage({ type: "sync" }).catch(() => {});
  load();
});
document.addEventListener("keydown", (e) => {
  if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName) || e.ctrlKey || e.metaKey || e.altKey) return;
  if ($("edit").open || $("coll-dialog").open) return;
  if (e.key === "/") {
    e.preventDefault();
    $("search").focus();
  } else if (e.key === "n") {
    e.preventDefault();
    openEditDialog(null);
  }
});

async function showStatus() {
  const cfg = await getConfig();
  const s = $("sync-status");
  if (!cfg.token) s.textContent = "Not connected";
  else if (cfg.lastError) s.textContent = "Sync problem: " + cfg.lastError;
  else s.textContent = cfg.lastSync ? "Synced " + new Date(cfg.lastSync).toLocaleTimeString() : "";
}

// Reload when a background sync finishes (it writes lastSync).
chrome.storage.onChanged.addListener((changes) => {
  if (changes.lastSync || changes.lastError || changes.user) { showStatus(); load(); }
});

load().then(showStatus);
requestSync();
