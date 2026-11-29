// Search language for the library, Spotlight and smart lists.
//   word  "exact phrase"  -word      free text (all must match; `or` starts an alternative)
//   tag:python  -tag:old  tag:"two words"
//   is:fav|unread|reading|read|archived|dead|pinned|ai|global|untagged   (-is:... negates)
//   has:notes|tags|description|summary
//   cat:name  board:name  domain:example.com  url:text
//   after:2025-01-31  before:2025-12-01  (also "7d", "2w", "3m", "1y" = within the last ...)
import { state } from "./state.js";

const DAY = 86400000;

export function tokenize(q) {
  const out = [];
  const re = /(-?)(?:(\w+):)?(?:"([^"]*)"|(\S+))/g;
  let m;
  while ((m = re.exec(q))) {
    const quoted = m[3] !== undefined;
    out.push({ neg: m[1] === "-", key: m[2] ? m[2].toLowerCase() : "", value: quoted ? m[3] : m[4], quoted });
  }
  return out;
}

function parseDate(v) {
  const rel = /^(\d+)([dwmy])$/i.exec(v);
  if (rel) return Date.now() - Number(rel[1]) * { d: 1, w: 7, m: 30, y: 365 }[rel[2].toLowerCase()] * DAY;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : t;
}

const IS = {
  fav: (b) => b.starred, star: (b) => b.starred, starred: (b) => b.starred,
  pinned: (b) => b.pinned, unread: (b) => b.status === "unread", reading: (b) => b.status === "reading",
  read: (b) => b.status === "read", archived: (b) => b.status === "archived", dead: (b) => b.status === "dead",
  ai: (b) => (b.ai_tags || []).length > 0, global: (b) => b.scope === "global", untagged: (b) => !(b.tags || []).length,
};
const HAS = {
  notes: (b) => !!b.notes, copy: (b) => !!b.archived_at, tags: (b) => (b.tags || []).length > 0, description: (b) => !!b.description, summary: (b) => !!b.summary,
};
const lc = (s) => String(s || "").toLowerCase();

/** Returns {groups: [[cond,…],…], text: [string per group], mentionsArchived}. A group is AND-ed, groups are OR-ed. */
export function parseQuery(q) {
  const groups = [[]];
  let mentionsArchived = false;
  for (const t of tokenize(q || "")) {
    if (!t.key && !t.quoted && t.value.toLowerCase() === "or") { if (groups[groups.length - 1].length) groups.push([]); continue; }
    const g = groups[groups.length - 1];
    const v = lc(t.value);
    if (!t.key) { g.push({ type: "text", neg: t.neg, value: v }); continue; }
    if (t.key === "is" && IS[v]) { g.push({ type: "fn", neg: t.neg, fn: IS[v] }); if (v === "archived") mentionsArchived = true; }
    else if (t.key === "has" && HAS[v]) g.push({ type: "fn", neg: t.neg, fn: HAS[v] });
    else if (t.key === "type" && ["link", "note", "image", "pdf"].includes(v)) g.push({ type: "fn", neg: t.neg, fn: (b) => (b.kind || "link") === v });
    else if (t.key === "tag") g.push({ type: "fn", neg: t.neg, fn: (b) => (b.tags || []).some((x) => lc(x) === v || (v.endsWith("*") && lc(x).startsWith(v.slice(0, -1)))) });
    else if (t.key === "cat" || t.key === "category") g.push({ type: "fn", neg: t.neg, fn: (b) => lc(state.categories.get(b.collection_id)?.name).includes(v) });
    else if (t.key === "board" || t.key === "collection") g.push({ type: "fn", neg: t.neg, fn: (b) => (b.boards || []).some((id) => lc(state.boards.get(id)?.name).includes(v)) });
    else if (t.key === "domain") g.push({ type: "fn", neg: t.neg, fn: (b) => { try { const host = new URL(b.url).hostname.toLowerCase(); return host === v || host.endsWith("." + v) || host.replace(/^www\./, "") === v; } catch (_) { return false; } } });
    else if (t.key === "url") g.push({ type: "fn", neg: t.neg, fn: (b) => lc(b.url).includes(v) });
    else if (t.key === "after" || t.key === "before") {
      const when = parseDate(v);
      if (when == null) g.push({ type: "text", neg: false, value: lc(t.key + ":" + t.value) });
      else g.push({ type: "fn", neg: t.neg, fn: t.key === "after" ? (b) => b.created_at >= when : (b) => b.created_at < when });
    } else g.push({ type: "text", neg: t.neg, value: lc(t.key + ":" + t.value) }); // unknown qualifier: treat as text
  }
  const kept = groups.filter((g) => g.length);
  return {
    groups: kept,
    text: kept.map((g) => g.filter((c) => c.type === "text" && !c.neg).map((c) => c.value).join(" ")),
    mentionsArchived,
    empty: !kept.length,
  };
}

function hay(b) {
  const cat = state.categories.get(b.collection_id)?.name || "";
  return `${b.title} ${(b.kind || "link") === "link" ? b.url : b.file_name || ""} ${b.description} ${b.notes} ${b.summary || ""} ${(b.tags || []).join(" ")} ${cat}`.toLowerCase();
}

/** `contentHits` is an optional array (one Set of ids per group) from the server full-text search. */
export function matches(b, parsed, contentHits = []) {
  if (parsed.empty) return true;
  return parsed.groups.some((g, gi) => {
    const h = hay(b);
    const textTerms = g.filter((c) => c.type === "text" && !c.neg);
    const localText = textTerms.every((c) => h.includes(c.value));
    const textOk = !textTerms.length || localText || !!contentHits[gi]?.has(b.id);
    if (!textOk) return false;
    return g.every((c) => {
      if (c.type === "text") return c.neg ? !h.includes(c.value) : true;
      return c.neg ? !c.fn(b) : !!c.fn(b);
    });
  });
}

export const matchesQuery = (b, q) => matches(b, parseQuery(q));

export const HELP = [
  ["tag:python  -tag:old", "has / does not have a tag"],
  ["is:fav  is:unread  is:archived  is:pinned", "state (also is:ai, is:untagged, is:dead, is:global)"],
  ["type:note  type:pdf  type:image  type:link", "kind of bookmark"],
  ["has:notes  has:summary  has:copy  has:tags", "has this field filled in"],
  ["cat:dev  board:reading  domain:github.com", "category, collection or website"],
  ["after:2025-01-31  before:2025-12-01  after:7d", "date added (7d, 2w, 3m, 1y = last …)"],
  ["\"exact phrase\"  -word", "phrase, or exclude a word"],
  ["rust or go", "either side may match"],
];
