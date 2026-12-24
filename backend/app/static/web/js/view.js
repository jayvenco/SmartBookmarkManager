// View state (what the user is looking at) and the filter/sort logic.
import { categoryAndDescendants, state, usageOf, emit, on } from "./state.js";
import { api } from "./api.js";
import { matches, parseQuery } from "./query.js";
import { smart, smartById } from "./smartlists.js";
import { saveStore, store } from "./utils.js";

export { matchesQuery } from "./query.js";

export const view = {
  mode: "all", // all | starred | recent | unread | archived | global | category | board | smart | notes
  smart: null, // smart list id
  category: null,
  board: null,
  tags: new Set(),
  status: "",
  q: "",
  sort: store("sort", "recent"),
  layout: store("layout", "grid"),
  cardSize: store("cardSize", 3), // 1 (small) .. 5 (large)
  gap: store("gap", 3), // 1 (tight) .. 5 (airy)
  catColors: store("catColors", false), // coloured card outline per category
  hideUntagged: store("hideUntagged", false), // hide bookmarks that have neither a category nor a tag
  sidebar: store("sidebar", true),
  detail: store("detail", true),
  selected: null, // bookmark id shown in the detail panel
  note: null, // note open on the Notes screen
  notesLayout: store("notesLayout", "list"),
  selectMode: false,
  picked: new Set(), // bulk selection
  lastPicked: null,
  limit: 120,
};

export function setView(patch) {
  const filterChanged = ["mode", "category", "board", "smart", "q", "status", "sort"].some((k) => k in patch && patch[k] !== view[k]);
  Object.assign(view, patch);
  if (filterChanged) view.limit = 120;
  for (const k of ["sort", "layout", "sidebar", "detail", "cardSize", "gap", "catColors", "hideUntagged", "notesLayout"]) if (k in patch) saveStore(k, view[k]);
  refreshContentHits();
  emit("view");
}

export function toggleTag(tag) {
  view.tags.has(tag) ? view.tags.delete(tag) : view.tags.add(tag);
  view.limit = 120;
  emit("view");
}

export function resetFilters() {
  view.tags.clear();
  view.status = "";
  view.q = "";
  view.limit = 120;
  emit("view");
}

export const CARD_MIN = [0, 150, 200, 255, 320, 400]; // px, indexed by view.cardSize
export const GAPS = [0, 4, 8, 12, 18, 28]; // px, indexed by view.gap

const DAY = 86400000;

/** No category and no tag: the bookmark is still unsorted. */
const isUnsorted = (b) => !b.collection_id && !(b.tags || []).length;
const hidden = (b) => view.hideUntagged && isUnsorted(b);

/** How many bookmarks the "hide without category and tag" option currently hides. */
export function hiddenCount() {
  if (!view.hideUntagged) return 0;
  let n = 0;
  for (const b of state.bookmarks.values()) if (isUnsorted(b)) n++;
  return n;
}

const ctx = { smart: null };

function inView(b) {
  switch (view.mode) {
    case "smart": return !ctx.smart || (matches(b, ctx.smart.parsed, ctx.smart.hits) && (b.status !== "archived" || ctx.smart.parsed.mentionsArchived));
    case "starred": return b.starred && b.status !== "archived";
    case "recent": return Date.now() - b.created_at < 7 * DAY && b.status !== "archived";
    case "unread": return b.status === "unread";
    case "archived": return b.status === "archived";
    case "global": return b.scope === "global";
    case "category": return categoryAndDescendants(view.category).has(b.collection_id) && b.status !== "archived";
    case "board": return (b.boards || []).includes(view.board);
    default: return b.status !== "archived";
  }
}

// Full-text hits from the server (page text, summaries) per free-text part of a query, cached for 30 s.
const contentCache = new Map(); // text -> { at, ids:Set }
const pending = new Set();
let ftsTimer = null;

function textsOf(parsed) { return parsed.text.filter((t) => t.length >= 3); }

function contentHits(parsed) {
  return parsed.text.map((t) => contentCache.get(t)?.ids);
}

export function refreshContentHits() {
  clearTimeout(ftsTimer);
  ftsTimer = setTimeout(async () => {
    const sl = view.mode === "smart" ? smartById(view.smart) : null;
    const wanted = [...textsOf(parseQuery(view.q)), ...(sl ? textsOf(parseQuery(sl.query)) : [])];
    const missing = wanted.filter((t) => !pending.has(t) && !(contentCache.get(t) && Date.now() - contentCache.get(t).at < 30000));
    if (!missing.length) return;
    missing.forEach((t) => pending.add(t));
    await Promise.all(missing.map(async (t) => {
      try { contentCache.set(t, { at: Date.now(), ids: new Set((await api("GET", "/search?q=" + encodeURIComponent(t))).ids) }); } catch (_) { /* local matching still works */ }
      pending.delete(t);
    }));
    emit("view");
  }, 250);
}

const SORTS = {
  recent: (a, b) => b.created_at - a.created_at,
  updated: (a, b) => b.updated_at - a.updated_at,
  visited: (a, b) => usageOf(b.id).last - usageOf(a.id).last || b.created_at - a.created_at,
  mostvisited: (a, b) => usageOf(b.id).count - usageOf(a.id).count || b.created_at - a.created_at,
  title: (a, b) => (a.title || a.url).localeCompare(b.title || b.url),
};
export const SORT_LABELS = { recent: "Recently added", updated: "Recently updated", visited: "Recently visited", mostvisited: "Most visited", title: "Title A-Z" };

export function visibleBookmarks() {
  const rows = [];
  const parsed = parseQuery(view.q);
  const hits = contentHits(parsed);
  const sl = view.mode === "smart" ? smartById(view.smart) : null;
  ctx.smart = sl ? { parsed: parseQuery(sl.query) } : null;
  if (ctx.smart) ctx.smart.hits = contentHits(ctx.smart.parsed);
  for (const b of state.bookmarks.values()) {
    if (hidden(b)) continue;
    if (view.status) {
      if (b.status !== view.status || !inViewIgnoringStatus(b)) continue;
    } else if (!inView(b)) continue;
    let ok = true;
    for (const t of view.tags) if (!(b.tags || []).includes(t)) { ok = false; break; }
    if (ok && matches(b, parsed, hits)) rows.push(b);
  }
  rows.sort(SORTS[view.sort] || SORTS.recent);
  // Pinned first, keeping the chosen order inside each group.
  return [...rows.filter((b) => b.pinned), ...rows.filter((b) => !b.pinned)];
}

// With an explicit status filter the "hide archived" part of a view must not apply.
function inViewIgnoringStatus(b) {
  switch (view.mode) {
    case "smart": return !ctx.smart || matches(b, ctx.smart.parsed, ctx.smart.hits);
    case "starred": return b.starred;
    case "recent": return Date.now() - b.created_at < 7 * DAY;
    case "unread": case "archived": return true;
    case "global": return b.scope === "global";
    case "category": return categoryAndDescendants(view.category).has(b.collection_id);
    case "board": return (b.boards || []).includes(view.board);
    default: return true;
  }
}

export function counts() {
  const lists = smart.lists.map((l) => ({ id: l.id, parsed: parseQuery(l.query), n: 0 }));
  const c = { bySmart: new Map(), notes: 0, all: 0, starred: 0, recent: 0, unread: 0, archived: 0, global: 0, byCategory: new Map(), byBoard: new Map(), tags: new Map() };
  const now = Date.now();
  for (const b of state.bookmarks.values()) {
    if (b.kind === "note" && b.status !== "archived") c.notes++; // the Notes screen shows every note
    if (hidden(b)) continue;
    const archived = b.status === "archived";
    if (archived) c.archived++;
    else {
      c.all++;
      if (b.starred) c.starred++;
      if (now - b.created_at < 7 * DAY) c.recent++;
      if (b.collection_id) c.byCategory.set(b.collection_id, (c.byCategory.get(b.collection_id) || 0) + 1);
    }
    if (b.status === "unread") c.unread++;
    if (b.scope === "global") c.global++;
    for (const l of lists) if (matches(b, l.parsed) && (!archived || l.parsed.mentionsArchived)) l.n++;
    for (const id of b.boards || []) c.byBoard.set(id, (c.byBoard.get(id) || 0) + 1);
    for (const t of b.tags || []) c.tags.set(t, (c.tags.get(t) || 0) + 1);
  }
  for (const l of lists) c.bySmart.set(l.id, l.n);
  return c;
}

// Keep the selection valid when data changes.
on("data", () => {
  if (view.selected && !state.bookmarks.has(view.selected)) view.selected = null;
  for (const id of [...view.picked]) if (!state.bookmarks.has(id)) view.picked.delete(id);
});
