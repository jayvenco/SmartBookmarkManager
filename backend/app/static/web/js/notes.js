// Notes screen: note previews on the left (list or grid), the chosen note on the right.
// A note is a bookmark with kind "note"; linking it to a category uses the same collection_id as links.
import { tagChip } from "./bm.js";
import { chipInput } from "./chips.js";
import { allTagNames, categoryOptions, confirmBox } from "./dialogs.js";
import { canEdit, categoryAndDescendants, removeBookmarks, saveBookmark, saveCategory, state } from "./state.js";
import { fmtDate, fmtDateTime, h, icon, setChildren, uuid } from "./utils.js";
import { setView, toggleTag, view } from "./view.js";

const NEW_CATEGORY = "__new__";
const NONE = "__none__";

let els = null;
let query = "";
let category = ""; // "" all, NONE without category, else a category id
let editor = null; // { id, save() } while a note is being written
let paneKey = "";

const isNote = (b) => b.kind === "note";
const firstLine = (text) => text.split("\n")[0].slice(0, 80);

function notes() {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const within = category && category !== NONE ? categoryAndDescendants(category) : null;
  return [...state.bookmarks.values()]
    .filter((b) => isNote(b) && b.status !== "archived")
    .filter((b) => (category === NONE ? !b.collection_id : within ? within.has(b.collection_id) : true))
    .filter((b) => { const hay = `${b.title} ${b.notes} ${(b.tags || []).join(" ")}`.toLowerCase(); return terms.every((t) => hay.includes(t)); })
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updated_at - a.updated_at);
}

/** Save what is being written and close the editor. */
export function leaveNotes() {
  if (!editor) return;
  const open = editor;
  editor = null;
  paneKey = "";
  open.save();
}

function openNote(id) {
  leaveNotes();
  setView({ note: id });
}

export function newNote() {
  leaveNotes();
  const id = uuid();
  editor = { id, save: () => {} };
  view.note = id;
  paneKey = "";
  if (view.mode !== "notes") setView({ mode: "notes" });
  else renderNotes();
}

export function focusNoteSearch() { els?.search.focus(); }

export function initNotes(root) {
  const search = h("input", { type: "search", placeholder: "Search notes…", "aria-label": "Search notes", oninput: (e) => { query = e.target.value; renderList(); } });
  const filter = h("select", { "aria-label": "Category", onchange: (e) => { category = e.target.value; renderList(); } });
  const listBtn = h("button", { type: "button", title: "List", onclick: () => setView({ notesLayout: "list" }) }, icon("list"));
  const gridBtn = h("button", { type: "button", title: "Grid", onclick: () => setView({ notesLayout: "grid" }) }, icon("grid"));
  const count = h("span", { class: "muted" });
  const list = h("div", { class: "notes-list" });
  const pane = h("article", { class: "note-pane" });
  const split = h("div", { class: "notes-split" },
    h("section", { class: "notes-left" },
      h("div", { class: "notes-head" },
        h("h2", {}, "Notes"), count, h("span", { class: "grow" }),
        h("button", { class: "btn primary sm", type: "button", title: "New note (N)", onclick: newNote }, icon("plus", 13), "New note")),
      h("div", { class: "notes-tools" }, search, filter, h("div", { class: "seg" }, listBtn, gridBtn)),
      list),
    pane);
  root.replaceChildren(split);
  els = { root, split, search, filter, listBtn, gridBtn, count, list, pane };
  paneKey = "";
}

function fillFilter() {
  categoryOptions(els.filter, category, { none: "All categories" });
  els.filter.append(h("option", { value: NONE }, "Without category"));
  els.filter.value = category;
  if (els.filter.value !== category) category = els.filter.value = "";
}

export function renderNotes() {
  if (!els) return;
  if (document.activeElement !== els.filter) fillFilter();
  els.listBtn.classList.toggle("active", view.notesLayout === "list");
  els.gridBtn.classList.toggle("active", view.notesLayout === "grid");
  // A note that disappeared (deleted here or on another device) closes the pane.
  if (view.note && !state.bookmarks.has(view.note) && editor?.id !== view.note) view.note = null;
  if (!view.note && els.root.clientWidth > 640) view.note = notes()[0]?.id || null;
  renderList();
  renderPane();
}

function renderList() {
  const rows = notes();
  els.count.textContent = String(rows.length);
  els.list.className = "notes-list " + view.notesLayout;
  if (!rows.length) {
    setChildren(els.list, h("div", { class: "empty" }, icon("edit", 28), h("span", {}, query || category ? "No notes match." : "No notes yet.")));
    return;
  }
  setChildren(els.list, rows.map((b) => {
    const cat = state.categories.get(b.collection_id);
    return h("button", { class: "note-item" + (b.id === view.note ? " sel" : ""), type: "button", onclick: () => openNote(b.id) },
      h("span", { class: "note-item-head" },
        h("strong", { class: "ellipsis" }, b.title || "Untitled"),
        h("span", { class: "note-item-date" }, fmtDate(b.updated_at))),
      h("span", { class: "note-item-text" }, (b.notes || "").slice(0, 240)),
      cat ? h("span", { class: "note-item-cat ellipsis" }, icon("folder", 11), " ", cat.name) : null);
  }));
}

/** Plain text with clickable web addresses. */
function linkify(text) {
  return text.split(/(https?:\/\/[^\s<>"]+)/g).map((part, i) =>
    (i % 2 ? h("a", { href: part, target: "_blank", rel: "noopener noreferrer" }, part) : part));
}

/** Category select that links the note; "+ New category…" asks for a name and creates it. */
function categoryLink(current, onPick) {
  const select = h("select", { class: "note-cat", "aria-label": "Category" });
  const name = h("input", { class: "note-cat hidden", placeholder: "New category name", maxlength: "200" });
  const fill = (id) => {
    categoryOptions(select, id);
    select.append(h("option", { value: NEW_CATEGORY }, "＋ New category…"));
  };
  fill(current);
  select.addEventListener("change", () => {
    const isNew = select.value === NEW_CATEGORY;
    name.classList.toggle("hidden", !isNew);
    if (isNew) name.focus();
    else onPick(select.value || null);
  });
  name.addEventListener("change", () => {
    const value = name.value.trim();
    if (!value) return;
    const id = saveCategory({ name: value }).id;
    name.value = "";
    name.classList.add("hidden");
    fill(id);
    onPick(id);
  });
  return [select, name];
}

function renderPane() {
  const b = view.note ? state.bookmarks.get(view.note) : null;
  const writing = !!editor && editor.id === view.note;
  els.split.classList.toggle("reading", !!b || writing);
  const cats = [...state.categories.values()].map((c) => c.id + c.name + c.parent_id).join();
  // While writing, never rebuild: that would move the cursor and drop unsaved text.
  const key = writing ? "write:" + editor.id : b ? `read:${b.id}:${b.updated_at}:${cats}` : "empty";
  if (key === paneKey) return;
  paneKey = key;
  if (writing) return renderEditor(b);
  if (!b) {
    setChildren(els.pane, h("div", { class: "empty" }, icon("edit", 32), h("span", {}, "Select a note, or create one.")));
    return;
  }
  const editable = canEdit(b);
  const edit = () => { editor = { id: b.id, save: () => {} }; renderPane(); };
  const body = h("div", { class: "note-body", ondblclick: editable ? edit : undefined }, b.notes ? linkify(b.notes) : h("span", { class: "muted" }, "Empty note."));
  setChildren(els.pane,
    h("div", { class: "note-bar" },
      h("button", { class: "btn sm note-back", type: "button", onclick: () => setView({ note: null }) }, "← Notes"),
      h("span", { class: "grow" }),
      editable ? h("button", { class: "btn sm", type: "button", onclick: edit }, icon("edit", 13), "Edit") : null,
      editable ? h("button", { class: "btn sm", type: "button", onclick: () => saveBookmark({ pinned: !b.pinned }, b) }, icon("pin", 13), b.pinned ? "Unpin" : "Pin") : null,
      editable ? h("button", { class: "btn sm danger", type: "button", onclick: async () => {
        if (await confirmBox("Delete note", `"${b.title || "Untitled"}" will be deleted.`)) removeBookmarks([b.id]);
      } }, "Delete") : null),
    h("h1", { class: "note-title" }, b.title || "Untitled"),
    h("div", { class: "note-meta" },
      editable ? categoryLink(b.collection_id, (id) => saveBookmark({ collection_id: id }, state.bookmarks.get(b.id)))
        : h("span", {}, state.categories.get(b.collection_id)?.name || "No category"),
      h("span", { class: "muted" }, "Updated " + fmtDateTime(b.updated_at))),
    (b.tags || []).length ? h("div", { class: "card-tags" }, b.tags.map((t) => tagChip(t, () => { toggleTag(t); setView({ mode: "all" }); }))) : null,
    body);
}

/** Inline editor with autosave; a new note is stored once it has a title or some text. */
function renderEditor(existing) {
  const id = editor.id;
  let collection = existing ? existing.collection_id : category && category !== NONE ? category : null;
  const title = h("input", { class: "note-title-input", value: existing?.title || "", placeholder: "Title", maxlength: "1000" });
  const text = h("textarea", { class: "note-text", placeholder: "Write your note…", maxlength: "20000" }, existing?.notes || "");
  const chips = chipInput({ initial: existing?.tags || [], suggestions: allTagNames() });
  const values = () => ({ title: title.value.trim() || firstLine(text.value.trim()), notes: text.value.trim(), tags: chips.get(), collection_id: collection });
  let saved = values();
  let timer = null;

  const save = () => {
    clearTimeout(timer);
    const next = values();
    const current = state.bookmarks.get(id);
    if (!current) {
      if (!next.title && !next.notes) return;
      if (existing) return; // deleted elsewhere while writing
      saveBookmark({ id, kind: "note", url: `sbm://note/${id}`, ...next });
      existing = state.bookmarks.get(id);
    } else {
      // Only send what was changed here, so edits from elsewhere survive.
      const patch = Object.fromEntries(Object.entries(next).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(saved[k])));
      if (!Object.keys(patch).length) return;
      saveBookmark(patch, current);
    }
    saved = next;
  };
  const later = () => { clearTimeout(timer); timer = setTimeout(save, 700); };
  editor.save = save;

  title.addEventListener("input", later);
  text.addEventListener("input", later);
  // Tags: save after one is added or removed, not while it is still being typed.
  chips.el.addEventListener("click", later);
  chips.el.addEventListener("change", later);
  chips.el.addEventListener("keydown", (e) => { if (["Enter", ",", "Backspace"].includes(e.key)) later(); });

  const done = () => {
    leaveNotes();
    if (!state.bookmarks.has(id)) view.note = null; // nothing was written
    renderNotes();
  };
  setChildren(els.pane,
    h("div", { class: "note-bar" },
      h("span", { class: "muted" }, "Saved automatically"),
      h("span", { class: "grow" }),
      h("button", { class: "btn primary sm", type: "button", onclick: done }, "Done")),
    title,
    h("div", { class: "note-meta" }, categoryLink(collection, (c) => { collection = c; save(); })),
    chips.el,
    text);
  els.pane.onfocusout = save;
  setTimeout(() => (existing ? text : title).focus(), 30);
}
