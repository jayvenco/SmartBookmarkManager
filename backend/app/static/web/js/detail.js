// Right column: everything about the selected bookmark.
import { ai, relatedTo, summarizeBookmark, tagBookmarks } from "./ai.js";
import { api } from "./api.js";
import { makePreview, prefs, removeCopy, saveCopy } from "./archive.js";
import { favTile, openBookmark, tagChip } from "./bm.js";
import { openReader } from "./reader.js";
import { KIND_LABEL, fileUrl, fmtSize } from "./files.js";
import { bookmarkDialog, confirmBox, moveDialog } from "./dialogs.js";
import { canEdit, removeBookmarks, saveBookmark, state, usageOf } from "./state.js";
import { domainOf, fmtDate, fmtDateTime, h, icon, setChildren, toast } from "./utils.js";
import { setView, toggleTag, view } from "./view.js";

export function renderDetail(root) {
  const b = view.selected && state.bookmarks.get(view.selected);
  if (!b) {
    setChildren(root, h("div", { class: "empty" }, icon("book", 32), h("span", {}, "Select a bookmark to see its details."), h("span", { class: "muted" }, "Double-click a card to open it.")));
    return;
  }
  const editable = canEdit(b);
  const usage = usageOf(b.id);
  const cat = state.categories.get(b.collection_id);
  const boards = (b.boards || []).map((id) => state.boards.get(id)).filter(Boolean);
  const owner = b.scope === "global" ? (b.owner_id === state.user.id ? "you" : "an admin") : null;

  const status = h("select", { disabled: !editable, onchange: (e) => saveBookmark({ status: e.target.value }, b) },
    ["unread", "reading", "read", "archived", "dead"].map((s) => h("option", { value: s }, s === "dead" ? "Dead link" : s[0].toUpperCase() + s.slice(1))));
  status.value = b.status;

  const notes = h("textarea", { class: "notes-box", placeholder: editable ? "Write your own notes…" : "", disabled: !editable }, b.notes || "");
  notes.addEventListener("blur", () => { if (editable && notes.value.trim() !== (b.notes || "")) saveBookmark({ notes: notes.value.trim() }, b); });

  const refresh = h("button", { class: "btn sm", type: "button", disabled: !editable, onclick: async () => {
    refresh.disabled = true;
    try {
      const r = await api("POST", "/fetch-meta", { url: b.url });
      if (!r.ok) throw new Error(r.error.replace(/_/g, " "));
      saveBookmark({ description: r.description || b.description, image: r.image || b.image, favicon: r.favicon || b.favicon, title: b.title || r.title }, b);
      toast("Details refreshed");
    } catch (e) {
      toast("Could not refresh: " + e.message, "error");
      refresh.disabled = false;
    }
  } }, icon("refresh", 13), "Refresh details");

  const aiBtn = ai.enabled && editable ? h("button", { class: "btn sm", type: "button", onclick: async () => {
    aiBtn.disabled = true;
    aiBtn.replaceChildren(icon("refresh", 13), "Tagging…");
    await tagBookmarks([b.id]);
    aiBtn.disabled = false;
    aiBtn.replaceChildren(icon("refresh", 13), (b.ai_tags || []).length ? "Re-tag with AI" : "Tag with AI");
  } }, icon("refresh", 13), (b.ai_tags || []).length ? "Re-tag with AI" : "Tag with AI") : null;

  const sumBtn = ai.enabled && editable && (ai.summaries || b.summary) ? h("button", { class: "btn sm", type: "button", onclick: async () => {
    sumBtn.disabled = true;
    sumBtn.textContent = "Summarising…";
    await summarizeBookmark(b.id);
  } }, icon("refresh", 13), b.summary ? "Re-summarise" : "Summarise with AI") : null;

  const copyBtn = (b.kind || "link") === "link" && /^https?:/i.test(b.url) ? (() => {
    const busy = (btn, text, job) => async () => { btn.disabled = true; btn.textContent = text; await job(); };
    const open = b.archived_at ? h("button", { class: "btn sm primary", type: "button", onclick: () => openReader(b, { canHighlight: true }) }, icon("book", 13), "Reader view") : null;
    const save = editable ? h("button", { class: "btn sm", type: "button" }, icon("refresh", 13), b.archived_at ? "Refresh copy" : "Save readable copy") : null;
    if (save) save.onclick = busy(save, "Saving…", () => saveCopy(b.id));
    const drop = editable && b.archived_at ? h("button", { class: "btn sm", type: "button", onclick: () => removeCopy(b.id) }, "Remove copy") : null;
    return h("div", { class: "detail-section" }, h("h4", {}, "Reader copy"),
      b.archived_at ? h("div", { class: "muted" }, `Saved ${fmtDateTime(b.archived_at)}. Readable even if the page disappears.`) : h("span", { class: "muted" }, "Keep the text of this page on your server and highlight passages."),
      h("div", { class: "detail-acts" }, open, save, drop));
  })() : null;

  const relatedBox = ai.semantic ? h("div", { class: "detail-section hidden" }, h("h4", {}, "Related")) : null;
  if (relatedBox) {
    relatedTo(b.id).then((hits) => {
      const items = hits.filter((x) => state.bookmarks.has(x.id));
      if (!items.length || !relatedBox.isConnected) return;
      relatedBox.classList.remove("hidden");
      relatedBox.append(...items.map((x) => h("a", { href: "#", class: "related-link", onclick: (e) => { e.preventDefault(); setView({ selected: x.id }); } }, state.bookmarks.get(x.id).title || state.bookmarks.get(x.id).url)));
    }).catch(() => {});
  }

  const previewSection = (b.kind || "link") === "link" && /^https?:/i.test(b.url) ? (() => {
    const run = (btn, source) => async () => { const label = btn.textContent; btn.disabled = true; btn.textContent = "Working…"; const ok = await makePreview(b.id, source); if (!ok) { btn.disabled = false; btn.textContent = label; } };
    const shot = editable && prefs.screenshots ? h("button", { class: "btn sm", type: "button" }, "Take screenshot") : null;
    const img = editable ? h("button", { class: "btn sm", type: "button" }, b.preview_at > 0 ? "Refresh page image" : "Get page image") : null;
    if (shot) shot.onclick = run(shot, "screenshot");
    if (img) img.onclick = run(img, "image");
    return h("div", { class: "detail-section" }, h("h4", {}, "Preview"),
      b.preview_at > 0 ? h("img", { class: "preview", src: `/ui/bookmarks/${b.id}/preview?v=${b.preview_at}`, alt: "", loading: "lazy", onerror: (e) => e.target.remove() }) : h("span", { class: "muted" }, "No preview image."),
      h("div", { class: "detail-acts" }, shot, img));
  })() : null;

  setChildren(root,
    h("div", { class: "detail-head" },
      favTile(b, true),
      h("div", { class: "grow" },
        h("h2", {}, b.title || b.url),
        (b.kind || "link") === "link"
          ? h("a", { href: b.url, target: "_blank", rel: "noopener noreferrer", class: "ellipsis", style: { display: "block" }, onclick: (e) => { if (/^https?:/i.test(b.url)) { e.preventDefault(); openBookmark(b); } } }, domainOf(b.url) || b.url)
          : h("div", { class: "muted ellipsis" }, KIND_LABEL[b.kind] + (b.file_name ? ` · ${b.file_name} · ${fmtSize(b.file_size)}` : ""))),
      h("button", { class: "icon-btn", type: "button", title: "Close", onclick: () => setView({ detail: false }) }, icon("x"))),
    owner ? h("div", { class: "note" }, `Global bookmark shared by ${owner}.` + (editable ? "" : " Read-only.")) : null,
    h("div", { class: "detail-acts" },
      b.kind === "note" ? null : h("button", { class: "btn primary", type: "button", onclick: () => openBookmark(b) || toast("This link type cannot be opened from the web app", "error") }, icon("link"), (b.kind || "link") === "link" ? "Visit" : "Open"),
      editable ? h("button", { class: "btn", type: "button", onclick: () => bookmarkDialog({ existing: b }) }, icon("edit"), "Edit") : null,
      editable ? h("button", { class: "btn", type: "button", onclick: () => moveDialog([b.id]) }, icon("folder"), "Move") : null,
      h("button", { class: "btn" + (b.starred ? " active" : ""), type: "button", disabled: !editable, onclick: () => saveBookmark({ starred: !b.starred }, b) }, icon("star"), b.starred ? "Starred" : "Star"),
      h("button", { class: "btn" + (b.pinned ? " active" : ""), type: "button", disabled: !editable, onclick: () => saveBookmark({ pinned: !b.pinned }, b) }, icon("pin"), b.pinned ? "Pinned" : "Pin"),
      editable ? h("button", { class: "btn danger", type: "button", onclick: async () => {
        if (await confirmBox("Delete bookmark", `"${b.title || b.url}" will be deleted.`)) removeBookmarks([b.id]);
      } }, icon("trash"), "Delete") : null),
    h("div", { class: "detail-section" }, h("h4", {}, "Read status"), status),
    b.kind === "image" && b.file_name ? h("div", { class: "detail-section" }, h("img", { class: "preview", src: fileUrl(b.id), alt: b.title || "", loading: "lazy" })) : null,
    previewSection,
    b.description ? h("div", { class: "detail-section" }, h("h4", {}, "Description"), h("div", {}, b.description)) : null,
    copyBtn,
    b.summary || sumBtn ? h("div", { class: "detail-section" }, h("h4", {}, "Summary"),
      b.summary ? h("div", { class: "summary-text" }, b.summary) : h("span", { class: "muted" }, "No summary yet"),
      h("div", { class: "detail-acts" }, sumBtn,
        b.summary && editable ? h("button", { class: "btn sm", type: "button", onclick: () => summarizeBookmark(b.id, true) }, "Remove") : null)) : null,
    h("div", { class: "detail-section" }, h("h4", {}, "Tags"),
      (b.tags || []).length ? h("div", { class: "card-tags" }, b.tags.map((t) => tagChip(t, () => toggleTag(t), view.tags.has(t), (b.ai_tags || []).includes(t)))) : h("span", { class: "muted" }, "No tags"),
      aiBtn),
    h("div", { class: "detail-section" }, h("h4", {}, "Organisation"),
      h("dl", { class: "kv" },
        h("dt", {}, "Category"), h("dd", {}, cat ? h("a", { href: "#", onclick: (e) => { e.preventDefault(); setView({ mode: "category", category: cat.id }); } }, cat.name) : h("span", { class: "muted" }, "None")),
        h("dt", {}, "Collections"), h("dd", {}, boards.length ? boards.map((x, i) => [i ? ", " : "", h("a", { href: "#", onclick: (e) => { e.preventDefault(); setView({ mode: "board", board: x.id }); } }, `${x.emoji || ""} ${x.name}`.trim())]) : h("span", { class: "muted" }, "None")))),
    relatedBox,
    h("div", { class: "detail-section" }, h("h4", {}, b.kind === "note" ? "Note" : "Notes"), notes),
    h("div", { class: "detail-section" }, h("h4", {}, "Activity"),
      h("dl", { class: "kv" },
        h("dt", {}, "Opened"), h("dd", {}, usage.count ? `${usage.count}× (last ${fmtDateTime(usage.last)})` : "Not yet"),
        h("dt", {}, "Added"), h("dd", {}, fmtDate(b.created_at)),
        h("dt", {}, "Updated"), h("dd", {}, fmtDateTime(b.updated_at)))),
    (b.kind || "link") === "link" ? h("div", { class: "detail-section" }, refresh) : null);
}
