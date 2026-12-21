// Import (browser HTML, JSON, CSV, OPML, Markdown/text, or any text read by the AI) and export (JSON, HTML, CSV,
// Markdown). Parsing happens in the browser; the result is written through the normal sync path.
import { ai } from "./ai.js";
import { api } from "./api.js";
import { openModal } from "./dialogs.js";
import { saveBookmark, saveCategory, state } from "./state.js";
import { h, icon, normalizeTags, normalizeUrl, toast } from "./utils.js";

const OK_URL = /^(https?|ftp):\/\//i;

// ---------- parsers: each returns [{url, title, tags, folder: [..], description, notes, created_at}] ----------
const toMs = (v) => {
  if (v == null || v === "") return 0;
  const n = Number(v);
  if (!Number.isNaN(n) && n > 0) return n < 1e11 ? n * 1000 : n; // seconds or milliseconds
  const t = Date.parse(v);
  return Number.isNaN(t) ? 0 : t;
};
const tagList = (t) => (Array.isArray(t) ? t.map((x) => (typeof x === "string" ? x : x?.name || x?.label || "")) : String(t || "").split(/[,;|]/));

export function parseNetscapeHtml(text) {
  const doc = new DOMParser().parseFromString(text, "text/html");
  const out = [];
  const entry = (link, path) => ({
    url: link.getAttribute("href") || "", title: link.textContent.trim(), folder: path,
    tags: (link.getAttribute("tags") || "").split(","), description: "", notes: "",
    created_at: toMs(link.getAttribute("add_date") || link.getAttribute("time_added")),
  });
  const walk = (dl, path) => {
    for (const child of dl.children) {
      if (child.tagName !== "DT") continue;
      const heading = child.querySelector(":scope > h3");
      const link = child.querySelector(":scope > a");
      if (heading) {
        let sub = child.querySelector(":scope > dl");
        if (!sub && child.nextElementSibling?.tagName === "DL") sub = child.nextElementSibling;
        if (sub) walk(sub, [...path, heading.textContent.trim()]);
      } else if (link) out.push(entry(link, path));
    }
  };
  const root = doc.querySelector("dl");
  if (root) walk(root, []);
  else {
    // Pocket export: <h1>Unread</h1><ul><li><a href tags time_added>…
    for (const a of doc.querySelectorAll("a[href]")) {
      const heading = a.closest("ul")?.previousElementSibling;
      out.push(entry(a, heading && /^H[1-6]$/.test(heading.tagName) && heading.textContent.trim() !== "Unread" ? [heading.textContent.trim()] : []));
    }
  }
  return out;
}

/** Tolerant JSON reader: our own export, Linkwarden, Omnivore, Karakeep, Raindrop and similar lists. */
export function parseJson(text) {
  const data = JSON.parse(text);
  const out = [];
  const visit = (node, folder, depth = 0) => {
    if (depth > 8) return;
    if (Array.isArray(node)) { node.forEach((n) => visit(n, folder, depth + 1)); return; }
    if (!node || typeof node !== "object") return;
    const url = node.url || node.href || node.link || node.content?.url;
    if (typeof url === "string" && /^https?:\/\//i.test(url.trim())) {
      const own = Array.isArray(node.folder) ? node.folder : node.folder ? String(node.folder).split("/") : node.category ? String(node.category).split("/") : null;
      out.push({
        url, title: node.title || node.name || node.content?.title || "",
        tags: tagList(node.tags ?? node.labels),
        folder: (own || folder).map((x) => String(x).trim()).filter(Boolean),
        description: node.description || node.excerpt || node.content?.description || "", notes: node.notes || node.note || "",
        created_at: toMs(node.created_at ?? node.createdAt ?? node.savedAt ?? node.added ?? node.created ?? node.date_added),
        starred: !!(node.starred || node.favorite || node.important),
      });
      return;
    }
    const label = typeof node.name === "string" ? node.name : typeof node.title === "string" ? node.title : "";
    const container = ["links", "bookmarks", "children", "items"].some((k) => Array.isArray(node[k]));
    for (const k of ["collections", "links", "bookmarks", "items", "children", "data"]) if (node[k]) visit(node[k], container && label ? [...folder, label] : folder, depth + 1);
  };
  visit(data, []);
  return out;
}

export function parseCsv(text) {
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === "," || ch === ";") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((c) => c.trim())) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim())) rows.push(row);
  if (!rows.length) return [];
  const head = rows[0].map((c) => c.trim().toLowerCase());
  const col = (...names) => head.findIndex((c) => names.includes(c));
  const iUrl = col("url", "href", "link"), iTitle = col("title", "name"), iTags = col("tags", "tag", "labels"),
    iFolder = col("folder", "category", "collection"), iDesc = col("description", "excerpt"), iNote = col("notes", "note"),
    iDate = col("created_at", "saved_at", "savedat", "date_added", "created", "added");
  if (iUrl < 0) throw new Error("The CSV needs a 'url' column.");
  return rows.slice(1).map((r) => ({
    url: r[iUrl] || "", title: iTitle >= 0 ? r[iTitle] || "" : "", tags: iTags >= 0 ? (r[iTags] || "").split(/[,;|]/) : [],
    folder: iFolder >= 0 ? (r[iFolder] || "").split("/").map((s) => s.trim()).filter(Boolean) : [],
    description: iDesc >= 0 ? r[iDesc] || "" : "", notes: iNote >= 0 ? r[iNote] || "" : "", created_at: iDate >= 0 ? toMs(r[iDate]) : 0,
  }));
}

/** OPML (feed readers, outliners): nested <outline> items, with url/htmlUrl/xmlUrl as the address. */
export function parseOpml(text) {
  const doc = new DOMParser().parseFromString(text, "text/xml");
  const out = [];
  const walk = (node, path) => {
    for (const o of node.children) {
      if (o.tagName.toLowerCase() !== "outline") continue;
      const label = o.getAttribute("title") || o.getAttribute("text") || "";
      const url = o.getAttribute("url") || o.getAttribute("htmlUrl") || o.getAttribute("xmlUrl") || "";
      if (/^https?:\/\//i.test(url)) out.push({ url, title: label, tags: (o.getAttribute("category") || "").split(","), folder: path, description: o.getAttribute("description") || "", notes: "", created_at: 0 });
      if (o.children.length) walk(o, label ? [...path, label] : path);
    }
  };
  const body = doc.querySelector("body");
  if (body) walk(body, []);
  return out;
}

/** Plain text and Markdown: [title](url) links and bare addresses; Markdown headings become folders. */
export function parseText(text) {
  const out = [];
  let folder = [];
  for (const line of text.split(/\r?\n/)) {
    const heading = line.match(/^#{1,6}\s+(.+?)\s*#*$/);
    if (heading) { folder = [heading[1].trim()]; continue; }
    const seen = new Set();
    for (const m of line.matchAll(/\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/g)) {
      seen.add(m[2]);
      out.push({ url: m[2], title: m[1], tags: [], folder, description: "", notes: "", created_at: 0 });
    }
    for (const m of line.matchAll(/https?:\/\/[^\s<>"')\]]+/g)) {
      const url = m[0].replace(/[.,;:!?]+$/, "");
      if (seen.has(url)) continue;
      const title = line.replace(m[0], "").replace(/^[\s\-*+>\d.)]+/, "").replace(/[\s:|\-–—]+$/, "").trim();
      out.push({ url, title: title.length < 200 ? title : "", tags: [], folder, description: "", notes: "", created_at: 0 });
    }
  }
  return out;
}

/** Picks a parser from the content first, the file name second. */
export function parseAny(name, text) {
  const lower = name.toLowerCase();
  const head = text.trimStart().slice(0, 400).toLowerCase();
  if (head.startsWith("{") || head.startsWith("[")) return parseJson(text);
  if (head.includes("<opml")) return parseOpml(text);
  if (head.startsWith("<") || /\.html?$/.test(lower)) return parseNetscapeHtml(text);
  if (lower.endsWith(".json")) return parseJson(text);
  const first = text.split(/\r?\n/, 1)[0].toLowerCase();
  if (lower.endsWith(".csv") || lower.endsWith(".tsv") || (/[,;]/.test(first) && /\b(url|link|href|address)\b/.test(first))) return parseCsv(text);
  return parseText(text);
}

// ---------- run ----------
export function runImport(entries) {
  const existing = new Set([...state.bookmarks.values()].map((b) => b.url));
  const cache = new Map(); // "a/b" -> category id
  for (const c of state.categories.values()) {
    if (c.scope === "global") continue;
    const path = [];
    for (let cur = c; cur; cur = state.categories.get(cur.parent_id)) path.unshift(cur.name);
    cache.set(path.join("/"), c.id);
  }
  const categoryFor = (folder) => {
    let parent = null, key = "";
    for (const name of folder) {
      key = key ? `${key}/${name}` : name;
      if (!cache.has(key)) cache.set(key, saveCategory({ name, parent_id: parent }).id);
      parent = cache.get(key);
    }
    return parent;
  };
  let added = 0, skipped = 0, invalid = 0;
  for (const e of entries) {
    if (!OK_URL.test((e.url || "").trim())) { invalid++; continue; }
    const url = normalizeUrl(e.url.trim());
    if (existing.has(url)) { skipped++; continue; }
    existing.add(url);
    saveBookmark({
      url, title: (e.title || "").trim().slice(0, 300) || url, description: (e.description || "").slice(0, 1000), notes: e.notes || "",
      tags: normalizeTags(e.tags || []), collection_id: categoryFor(e.folder || []), status: "read", starred: !!e.starred,
      ...(e.created_at ? { created_at: e.created_at } : {}),
    });
    added++;
  }
  return { added, skipped, invalid };
}

const mine = () => [...state.bookmarks.values()].filter((b) => b.owner_id === state.user.id && (b.kind || "link") === "link");
const stamp = () => new Date().toISOString().slice(0, 10);

function download(name, mime, content) {
  const blob = new Blob([content], { type: mime });
  const a = h("a", { href: URL.createObjectURL(blob), download: name });
  document.body.append(a);
  a.click();
  a.remove();
}

export function exportJson() {
  const bookmarks = mine().map((b) => ({
    url: b.url, title: b.title, description: b.description, notes: b.notes, tags: b.tags, starred: b.starred, status: b.status,
    folder: folderPath(b.collection_id), created_at: b.created_at,
  }));
  download(`bookmarks-${stamp()}.json`, "application/json", JSON.stringify({ exported_at: new Date().toISOString(), bookmarks }, null, 2));
  toast(`Exported ${bookmarks.length} bookmarks`);
}

const esc = (t) => String(t ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Netscape bookmark file: opens in Chrome, Edge, Firefox, Safari and most managers. */
export function exportHtml() {
  const list = mine();
  const tree = { items: [], kids: new Map() };
  for (const b of list) {
    let node = tree;
    for (const name of folderPath(b.collection_id)) {
      if (!node.kids.has(name)) node.kids.set(name, { items: [], kids: new Map() });
      node = node.kids.get(name);
    }
    node.items.push(b);
  }
  const lines = ["<!DOCTYPE NETSCAPE-Bookmark-file-1>", '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">', "<TITLE>Bookmarks</TITLE>", "<H1>Bookmarks</H1>"];
  const emit = (node, pad) => {
    lines.push(`${pad}<DL><p>`);
    for (const [name, kid] of node.kids) { lines.push(`${pad}  <DT><H3>${esc(name)}</H3>`); emit(kid, pad + "  "); }
    for (const b of node.items) {
      lines.push(`${pad}  <DT><A HREF="${esc(b.url)}" ADD_DATE="${Math.round((b.created_at || 0) / 1000)}"${b.tags?.length ? ` TAGS="${esc(b.tags.join(","))}"` : ""}>${esc(b.title || b.url)}</A>`);
      if (b.description) lines.push(`${pad}  <DD>${esc(b.description)}`);
    }
    lines.push(`${pad}</DL><p>`);
  };
  emit(tree, "");
  download(`bookmarks-${stamp()}.html`, "text/html", lines.join("\n"));
  toast(`Exported ${list.length} bookmarks`);
}

export function exportCsv() {
  const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const rows = [["url", "title", "description", "notes", "tags", "folder", "starred", "status", "created_at"].join(",")]
    .concat(mine().map((b) => [b.url, b.title, b.description, b.notes, (b.tags || []).join(","), folderPath(b.collection_id).join("/"), b.starred ? "1" : "0", b.status, b.created_at ? new Date(b.created_at).toISOString() : ""].map(q).join(",")));
  download(`bookmarks-${stamp()}.csv`, "text/csv", "\ufeff" + rows.join("\r\n"));
  toast(`Exported ${rows.length - 1} bookmarks`);
}

export function exportMarkdown() {
  const list = mine();
  const groups = new Map();
  for (const b of list) {
    const key = folderPath(b.collection_id).join(" / ") || "Unsorted";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(b);
  }
  const out = ["# Bookmarks", ""];
  for (const [name, items] of [...groups].sort((a, b) => a[0].localeCompare(b[0]))) {
    out.push(`## ${name}`, "");
    for (const b of items) out.push(`- [${(b.title || b.url).replace(/[\[\]]/g, "")}](${b.url})` + (b.tags?.length ? " " + b.tags.map((t) => `#${t.replace(/\s+/g, "-")}`).join(" ") : ""));
    out.push("");
  }
  download(`bookmarks-${stamp()}.md`, "text/markdown", out.join("\n"));
  toast(`Exported ${list.length} bookmarks`);
}

function folderPath(id) {
  const path = [];
  for (let c = state.categories.get(id); c; c = state.categories.get(c.parent_id)) path.unshift(c.name);
  return path;
}

// ---------- AI reading ----------
const AI_ERRORS = {
  ai_not_configured: "Set up an AI provider in Settings first.",
  too_many_requests: "Slow down a moment and try again.",
  provider_bad_response: "The AI answered in an unexpected way.",
  provider_unreachable: "The AI provider could not be reached.",
};

function chunksOf(text, size = 11000, max = 10) {
  const out = [];
  let cur = "";
  for (const line of text.split(/\r?\n/)) {
    if (cur.length + line.length + 1 > size && cur) { out.push(cur); cur = ""; }
    cur += (cur ? "\n" : "") + line.slice(0, size);
  }
  if (cur) out.push(cur);
  return { chunks: out.slice(0, max), cut: out.length > max };
}

/** Sends the text to the server's AI in pieces and merges the bookmarks it finds. */
export async function readWithAi(text, onProgress = () => {}) {
  const { chunks, cut } = chunksOf(text);
  const found = new Map();
  for (let i = 0; i < chunks.length; i++) {
    onProgress(i + 1, chunks.length);
    const r = await api("POST", "/import-ai", { text: chunks[i] });
    for (const b of r.bookmarks) if (!found.has(b.url)) found.set(b.url, { ...b, notes: "", created_at: 0 });
    if (i < chunks.length - 1) await new Promise((res) => setTimeout(res, 1100));
  }
  return { entries: [...found.values()], cut };
}

// ---------- dialog ----------
export function openImporter() {
  return openModal((close) => {
    let entries = [];
    let source = "";
    const info = h("div", { class: "muted" }, "Choose a file: browser HTML (Chrome, Edge, Firefox, Safari, Pocket), JSON (Linkwarden, Karakeep, Raindrop, Pinboard, this app), CSV, OPML, Markdown or any text with links. Or paste text below.");
    const err = h("div", { class: "err" });
    const go = h("button", { class: "btn primary", type: "button", disabled: true }, "Import");
    const aiBtn = h("button", { class: "btn", type: "button", disabled: true, title: ai.enabled ? "Let the AI read this text, whatever the format" : "Set up an AI provider in Settings first" }, icon("globe"), "Read with AI");
    const paste = h("textarea", { rows: 4, placeholder: "…or paste text, links or a table here" });

    const summarize = (list, prefix = "") => {
      const valid = list.filter((e) => OK_URL.test((e.url || "").trim()));
      const folders = new Set(valid.map((e) => (e.folder || []).join("/")).filter(Boolean));
      info.textContent = prefix + `${valid.length} bookmarks found in ${folders.size} folders` + (list.length - valid.length ? ` (${list.length - valid.length} skipped: not a web link)` : "") + ". Bookmarks you already have are skipped.";
      go.disabled = !valid.length;
    };
    const load = (name, text) => {
      err.textContent = "";
      go.disabled = true;
      source = text;
      aiBtn.disabled = !ai.enabled || !text.trim();
      if (!text.trim()) { entries = []; return; }
      try {
        entries = parseAny(name, text);
        summarize(entries);
        if (!entries.length) info.textContent = "No bookmarks recognised." + (ai.enabled ? " Try “Read with AI”." : "");
      } catch (e) {
        entries = [];
        err.textContent = "Could not read this as a standard format: " + e.message + (ai.enabled ? " Try “Read with AI”." : "");
      }
    };
    const file = h("input", { type: "file", accept: ".html,.htm,.json,.csv,.tsv,.opml,.xml,.md,.txt,text/*,application/json", onchange: async () => {
      const f = file.files[0];
      if (f) { paste.value = ""; load(f.name, await f.text()); }
    } });
    let timer;
    paste.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => load("pasted.txt", paste.value), 300); });
    aiBtn.addEventListener("click", async () => {
      err.textContent = "";
      aiBtn.disabled = true;
      go.disabled = true;
      try {
        const r = await readWithAi(source, (i, n) => { info.textContent = `The AI is reading part ${i} of ${n}…`; });
        entries = r.entries;
        summarize(entries, "AI: ");
        if (r.cut) info.textContent += " Only the first part of a very large file was read.";
      } catch (e) {
        err.textContent = AI_ERRORS[e.detail] || "The AI could not read this.";
      } finally { aiBtn.disabled = !ai.enabled || !source.trim(); }
    });
    go.addEventListener("click", () => {
      const r = runImport(entries);
      toast(`Imported ${r.added} bookmarks` + (r.skipped ? `, ${r.skipped} duplicates skipped` : ""));
      close(true);
    });
    const exp = (label, fn) => h("button", { class: "btn sm", type: "button", onclick: fn }, icon("download"), label);
    return h("div", { class: "modal-body" },
      h("h3", {}, "Import bookmarks"),
      file, paste, info, err,
      ai.enabled ? h("div", { class: "note" }, "“Read with AI” sends the text to your AI provider. It works with any format, but check the result: the AI can misread.") : null,
      h("div", { class: "modal-actions" }, aiBtn, h("span", { class: "spacer" }), h("button", { class: "btn", type: "button", onclick: () => close() }, "Cancel"), go),
      h("div", { class: "field" }, "Export my bookmarks",
        h("div", { class: "modal-actions" }, exp("HTML", exportHtml), exp("CSV", exportCsv), exp("JSON", exportJson), exp("Markdown", exportMarkdown))));
  });
}
