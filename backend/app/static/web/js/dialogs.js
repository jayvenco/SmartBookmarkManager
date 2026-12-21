import { api } from "./api.js";
import { chipInput } from "./chips.js";
import { ACCEPT, MAX_UPLOAD_MB, UPLOAD_ERRORS, kindOfFile, uploadFile } from "./files.js";
import { HELP } from "./query.js";
import { newSmartId, saveSmart, smart } from "./smartlists.js";
import {
  addToBoard, canAddToBoard, canEdit, pull, categoryAndDescendants, categoryTree, findByUrl, removeBookmarks, removeBoard,
  removeCategory, saveBoard, saveBookmark, saveCategory, state, updateBookmarks,
} from "./state.js";
import { h, looksLikeUrl, normalizeUrl, toast, uuid } from "./utils.js";

/** Opens a modal built by `build(close)`. Resolves with whatever `close(value)` is called with. */
export function openModal(build) {
  return new Promise((resolve) => {
    const dlg = h("dialog", { class: "modal" });
    const close = (value) => { if (dlg.open) dlg.close(); resolve(value); };
    dlg.append(build(close));
    dlg.addEventListener("close", () => { dlg.remove(); resolve(undefined); });
    document.body.append(dlg);
    dlg.showModal();
  });
}

export function confirmBox(title, text, okLabel = "Delete") {
  return openModal((close) =>
    h("div", { class: "modal-body" },
      h("h3", {}, title),
      h("div", { class: "muted" }, text),
      h("div", { class: "modal-actions" },
        h("span", { class: "spacer" }),
        h("button", { class: "btn", type: "button", onclick: () => close(false) }, "Cancel"),
        h("button", { class: "btn primary", type: "button", onclick: () => close(true) }, okLabel)))
  ).then((v) => v === true);
}

// ---------- shared pieces ----------
export function categoryOptions(select, selected, { excludeTree = null, none = "No category" } = {}) {
  const banned = excludeTree ? categoryAndDescendants(excludeTree) : new Set();
  select.replaceChildren(h("option", { value: "" }, none));
  for (const c of categoryTree()) {
    if (banned.has(c.id)) continue;
    select.append(h("option", { value: c.id }, "  ".repeat(c.depth) + c.name + (c.scope === "global" ? " (global)" : "")));
  }
  select.value = selected && state.categories.has(selected) ? selected : "";
}

const NEW_CATEGORY = "__new__";

/** Category select with "+ New category…" at the end: typing a name creates it when the form is saved. */
export function categoryPicker(selected, opts = {}) {
  const select = h("select", {});
  categoryOptions(select, selected, opts);
  select.append(h("option", { value: NEW_CATEGORY }, "＋ New category…"));
  const name = h("input", { class: "hidden", placeholder: "New category name", maxlength: "200" });
  select.addEventListener("change", () => {
    const isNew = select.value === NEW_CATEGORY;
    name.classList.toggle("hidden", !isNew);
    if (isNew) name.focus();
  });
  return {
    el: h("div", { class: "cat-picker" }, select, name),
    select,
    /** Category id (or null); creates the new category first when one was typed. */
    get() {
      if (select.value !== NEW_CATEGORY) return select.value || null;
      const n = name.value.trim();
      return n ? saveCategory({ name: n }).id : null;
    },
  };
}

const field = (label, control) => h("label", { class: "field" }, label, control);
const isAdmin = () => state.user.role === "admin";

export function allTagNames() {
  const counts = new Map();
  for (const b of state.bookmarks.values()) for (const t of b.tags || []) counts.set(t, (counts.get(t) || 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([t]) => t);
}

// ---------- bookmark ----------
export function bookmarkDialog({ existing = null, url = "", kind: wanted = "link" } = {}) {
  const kind = existing?.kind || wanted;
  if (!existing && kind === "image") return fileDialog();
  return openModal((close) => {
    const isLink = kind === "link";
    const isNote = kind === "note";
    const newId = existing?.id || uuid();
    const editable = existing ? canEdit(existing) : true;
    let image = existing?.image || "";
    let favicon = existing?.favicon || "";

    const urlIn = h("input", { value: existing?.url || url, placeholder: "https://…", required: true });
    const title = h("input", { value: existing?.title || "", placeholder: "Title" });
    const desc = h("textarea", { rows: 2, placeholder: "Short description" }, existing?.description || "");
    const notes = h("textarea", { rows: isNote ? 10 : 3, placeholder: isNote ? "Write your note…" : "Your notes" }, existing?.notes || "");
    const chips = chipInput({ initial: existing?.tags || [], suggestions: allTagNames(), onEnterEmpty: () => form.requestSubmit() });
    const cat = categoryPicker(existing?.collection_id);
    const status = h("select", {}, ["unread", "reading", "read", "archived"].map((s) => h("option", { value: s }, s[0].toUpperCase() + s.slice(1))));
    status.value = existing?.status === "dead" ? "dead" : existing?.status || "unread";
    if (existing?.status === "dead") status.append(h("option", { value: "dead" }, "Dead link"));
    const starred = h("input", { type: "checkbox", checked: !!existing?.starred });
    const pinned = h("input", { type: "checkbox", checked: !!existing?.pinned });
    const global = h("input", { type: "checkbox", checked: existing?.scope === "global" });
    const boardChecks = [...state.boards.values()].filter((b) => canAddToBoard(b) || (existing?.boards || []).includes(b.id)).sort((a, b) => a.name.localeCompare(b.name)).map((b) => ({
      id: b.id,
      box: h("input", { type: "checkbox", checked: (existing?.boards || []).includes(b.id) }),
      el: null,
    }));
    for (const bc of boardChecks) {
      const b = state.boards.get(bc.id);
      bc.el = h("label", { class: "check" }, bc.box, `${b.emoji || ""} ${b.name}`.trim());
    }
    const err = h("div", { class: "err" });
    const dupe = h("div", { class: "note hidden" });
    const fetchBtn = h("button", { class: "btn sm", type: "button", onclick: () => fetchMeta(true) }, "Fetch details");

    async function fetchMeta(force) {
      const raw = looksLikeUrl(urlIn.value) || urlIn.value.trim();
      if (!/^https?:\/\//i.test(raw)) return;
      fetchBtn.disabled = true;
      fetchBtn.textContent = "Fetching…";
      try {
        const r = await api("POST", "/fetch-meta", { url: raw });
        if (r.ok) {
          if (force || !title.value.trim()) title.value = r.title || title.value;
          if (force || !desc.value.trim()) desc.value = r.description || desc.value;
          image = r.image || image;
          favicon = r.favicon || favicon;
        } else if (force) {
          err.textContent = "Could not read that page (" + r.error.replace(/_/g, " ") + "). You can still fill the details in yourself.";
        }
      } catch (_) {
        if (force) err.textContent = "Could not fetch details right now.";
      } finally {
        fetchBtn.disabled = false;
        fetchBtn.textContent = "Fetch details";
      }
    }

    function checkDupe() {
      const found = urlIn.value.trim() && findByUrl(urlIn.value.trim());
      const other = found && found.id !== existing?.id ? found : null;
      dupe.classList.toggle("hidden", !other);
      dupe.textContent = other ? `Already saved as "${other.title || other.url}".` : "";
    }
    urlIn.addEventListener("input", checkDupe);
    urlIn.addEventListener("blur", () => { urlIn.value = looksLikeUrl(urlIn.value) || urlIn.value; if (!existing) fetchMeta(false); });
    if (!existing && urlIn.value) setTimeout(() => { checkDupe(); fetchMeta(false); }, 0);

    const form = h("form", { class: "modal-body", onsubmit: (e) => {
      e.preventDefault();
      const raw = isLink ? looksLikeUrl(urlIn.value) || urlIn.value.trim() : existing?.url || `sbm://note/${newId}`;
      if (isLink && !/^(https?|ftp|file|edge|chrome):\/\/\S+/i.test(raw)) { err.textContent = "Enter a valid URL."; return; }
      if (!isLink && !title.value.trim() && !notes.value.trim()) { err.textContent = "Give the " + (isNote ? "note" : "bookmark") + " a title or some text."; return; }
      const patch = {
        ...(existing ? {} : { id: newId, kind }),
        url: raw, title: title.value.trim() || (isLink ? raw : notes.value.trim().split("\n")[0].slice(0, 80)), description: desc.value.trim(), notes: notes.value.trim(),
        tags: chips.get(), collection_id: cat.get(), status: status.value, starred: starred.checked, pinned: pinned.checked,
        boards: boardChecks.filter((b) => b.box.checked).map((b) => b.id), image, favicon,
      };
      if (isAdmin() && (!existing || existing.owner_id === state.user.id)) patch.scope = global.checked ? "global" : "private";
      close(saveBookmark(patch, existing));
    } },
      h("h3", {}, existing ? (editable ? "Edit " + (isNote ? "note" : "bookmark") : "Bookmark (read-only)") : isNote ? "New note" : "New bookmark"),
      existing ? null : newTypeSwitch(kind, close),
      isLink ? field("URL", h("div", { class: "row2", style: { gridTemplateColumns: "1fr auto" } }, urlIn, fetchBtn)) : null,
      isLink ? dupe : null,
      field("Title", title),
      isNote ? null : field("Description", desc),
      field("Tags", chips.el),
      h("div", { class: "row2" }, field("Category", cat.el), field("Status", status)),
      boardChecks.length ? field("Collections", h("div", { class: "checklist" }, boardChecks.map((b) => b.el))) : null,
      field(isNote ? "Note" : "Notes", notes),
      h("div", { class: "row2" },
        h("label", { class: "check" }, starred, "Starred"),
        h("label", { class: "check" }, pinned, "Pinned")),
      isAdmin() && (!existing || existing.owner_id === state.user.id)
        ? h("label", { class: "check" }, global, "Global: visible to all users (read-only for them)") : null,
      err,
      h("div", { class: "modal-actions" },
        existing && editable ? h("button", { class: "btn danger", type: "button", onclick: async () => {
          if (await confirmBox("Delete bookmark", `"${existing.title || existing.url}" will be deleted.`)) { removeBookmarks([existing.id]); close(null); }
        } }, "Delete") : null,
        h("span", { class: "spacer" }),
        h("button", { class: "btn", type: "button", onclick: () => close() }, "Cancel"),
        editable ? h("button", { class: "btn primary", type: "submit" }, "Save") : null));
    if (!editable) form.querySelectorAll("input, select, textarea, button:not(.btn)").forEach((el) => (el.disabled = true));
    setTimeout(() => (existing || !isLink ? title : urlIn.value ? title : urlIn).focus(), 30);
    return form;
  });
}

// Link | Note | File switch at the top of the "new" dialogs.
function newTypeSwitch(active, close) {
  const go = (kind) => { close(null); setTimeout(() => (kind === "image" ? fileDialog() : bookmarkDialog({ kind })), 0); };
  return h("div", { class: "seg" }, [["link", "Link"], ["note", "Note"], ["image", "File"]].map(([k, label]) =>
    h("button", { type: "button", class: active === k || (active === "pdf" && k === "image") ? "active" : "", onclick: () => k !== active && go(k) }, label)));
}

// ---------- upload an image or PDF ----------
export function fileDialog({ file = null } = {}) {
  return openModal((close) => {
    const input = h("input", { type: "file", accept: ACCEPT, required: true });
    const title = h("input", { placeholder: "Title (defaults to the file name)" });
    const chips = chipInput({ initial: [], suggestions: allTagNames(), onEnterEmpty: () => form.requestSubmit() });
    const cat = categoryPicker(null);
    const notes = h("textarea", { rows: 2, placeholder: "Your notes" });
    const err = h("div", { class: "err" });
    const submit = h("button", { class: "btn primary", type: "submit" }, "Upload");
    const pick = (f) => { if (f) { if (!title.value) title.value = f.name.replace(/\.[^.]+$/, ""); } };
    input.addEventListener("change", () => pick(input.files[0]));
    if (file) { const dt = new DataTransfer(); dt.items.add(file); input.files = dt.files; pick(file); }
    const form = h("form", { class: "modal-body", onsubmit: async (e) => {
      e.preventDefault();
      const f = input.files[0];
      if (!f) return;
      if (f.size > MAX_UPLOAD_MB * 1048576) { err.textContent = UPLOAD_ERRORS.file_too_large; return; }
      submit.disabled = true;
      submit.textContent = "Uploading…";
      const id = uuid();
      saveBookmark({ id, kind: kindOfFile(f), url: `sbm://file/${id}`, title: title.value.trim() || f.name, tags: chips.get(), collection_id: cat.get(), notes: notes.value.trim() });
      try {
        await uploadFile(id, f);
        await pull();
        toast("File saved");
        close(id);
      } catch (ex) {
        removeBookmarks([id]);
        err.textContent = UPLOAD_ERRORS[ex.detail] || "Upload failed (" + (ex.detail || ex.message) + ").";
        submit.disabled = false;
        submit.textContent = "Upload";
      }
    } },
      h("h3", {}, "New file"),
      newTypeSwitch("image", close),
      field("Image or PDF (up to " + MAX_UPLOAD_MB + " MB)", input),
      field("Title", title),
      field("Tags", chips.el),
      field("Category", cat.el),
      field("Notes", notes),
      err,
      h("div", { class: "modal-actions" }, h("span", { class: "spacer" }), h("button", { class: "btn", type: "button", onclick: () => close() }, "Cancel"), submit));
    return form;
  });
}

// ---------- category ----------
export function categoryDialog({ existing = null, parent = null } = {}) {
  return openModal((close) => {
    const editable = existing ? canEdit(existing) : true;
    const name = h("input", { value: existing?.name || "", required: true, placeholder: "Name" });
    const par = h("select", {});
    categoryOptions(par, existing ? existing.parent_id : parent, { excludeTree: existing?.id, none: "Top level" });
    const global = h("input", { type: "checkbox", checked: existing?.scope === "global" });
    const form = h("form", { class: "modal-body", onsubmit: (e) => {
      e.preventDefault();
      const patch = { name: name.value.trim(), parent_id: par.value || null };
      if (isAdmin() && (!existing || existing.owner_id === state.user.id)) patch.scope = global.checked ? "global" : "private";
      close(saveCategory(patch, existing));
    } },
      h("h3", {}, existing ? "Edit category" : "New category"),
      field("Name", name),
      field("Parent", par),
      isAdmin() && (!existing || existing.owner_id === state.user.id) ? h("label", { class: "check" }, global, "Global: visible to all users") : null,
      h("div", { class: "modal-actions" },
        existing && editable ? h("button", { class: "btn danger", type: "button", onclick: async () => {
          if (await confirmBox("Delete category", "Its bookmarks and subcategories move up one level.")) { removeCategory(existing); close(null); }
        } }, "Delete") : null,
        h("span", { class: "spacer" }),
        h("button", { class: "btn", type: "button", onclick: () => close() }, "Cancel"),
        editable ? h("button", { class: "btn primary", type: "submit" }, "Save") : null));
    if (!editable) form.querySelectorAll("input, select").forEach((el) => (el.disabled = true));
    setTimeout(() => name.focus(), 30);
    return form;
  });
}

// ---------- collection (board) ----------
const BOARD_COLORS = ["", "#3b82f6", "#8b5cf6", "#ec4899", "#ef4444", "#f59e0b", "#10b981", "#06b6d4"];

export function boardDialog({ existing = null, ids = [] } = {}) {
  return openModal((close) => {
    const editable = existing ? canEdit(existing) : true;
    let color = existing?.color || "";
    const name = h("input", { value: existing?.name || "", required: true, placeholder: "Collection name" });
    const emoji = h("input", { value: existing?.emoji || "", maxlength: "4", placeholder: "🎨" });
    const global = h("input", { type: "checkbox", checked: existing?.scope === "global" });
    const sw = h("div", { class: "swatches" });
    const paint = () => sw.replaceChildren(...BOARD_COLORS.map((c) =>
      h("button", { type: "button", class: "swatch" + (c === color ? " on" : ""), title: c || "none",
        style: { background: c || "transparent", borderColor: c === color ? "var(--text)" : "var(--border)" },
        onclick: () => { color = c; paint(); } })));
    paint();
    // sharing (owner of a private collection only)
    const canShare = !existing || (existing.owner_id === state.user.id && existing.scope !== "global");
    let rows = (existing?.shared_with || []).map((s) => ({ ...s }));
    const shareBox = h("div", { class: "feed-list" });
    const shareUser = h("input", { placeholder: "Username", maxlength: "64" });
    const shareRole = h("select", {}, h("option", { value: "viewer" }, "Can view"), h("option", { value: "editor" }, "Can add bookmarks"));
    const err = h("div", { class: "err" });
    const paintShares = () => shareBox.replaceChildren(...rows.map((r, i) => h("div", { class: "feed-row" },
      h("div", { class: "grow" }, r.username), h("span", { class: "muted" }, r.role === "editor" ? "Can add bookmarks" : "Can view"),
      h("button", { class: "btn sm", type: "button", onclick: () => { rows.splice(i, 1); paintShares(); } }, "Remove"))));
    paintShares();
    const addShare = () => {
      const u = shareUser.value.trim().toLowerCase();
      if (!u) return;
      rows = rows.filter((r) => r.username !== u).concat({ username: u, role: shareRole.value });
      shareUser.value = "";
      paintShares();
    };
    shareUser.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); addShare(); } });
    const form = h("form", { class: "modal-body", onsubmit: async (e) => {
      e.preventDefault();
      err.textContent = "";
      addShare();
      const patch = { name: name.value.trim(), emoji: emoji.value.trim(), color };
      if (isAdmin() && (!existing || existing.owner_id === state.user.id)) patch.scope = global.checked ? "global" : "private";
      const board = saveBoard(patch, existing);
      if (ids.length) addToBoard(ids, board.id);
      const before = JSON.stringify((existing?.shared_with || []).map((s) => [s.username, s.role]).sort());
      const after = JSON.stringify(rows.map((s) => [s.username, s.role]).sort());
      if (canShare && patch.scope !== "global" && before !== after) {
        try {
          await pull(); // the server must know the collection first
          await api("PUT", `/boards/${board.id}/shares`, { shares: rows.map((s) => ({ username: s.username, role: s.role })) });
          await pull();
        } catch (ex) {
          err.textContent = ex.detail?.startsWith("unknown_user:") ? `There is no user called "${ex.detail.slice(13)}".` : ex.detail === "cannot_share_with_self" ? "You cannot share with yourself." : "Could not update sharing.";
          return;
        }
      }
      close(board);
    } },
      h("h3", {}, existing ? "Edit collection" : ids.length ? `New collection from ${ids.length} bookmark${ids.length === 1 ? "" : "s"}` : "New collection"),
      h("div", { class: "row2", style: { gridTemplateColumns: "90px 1fr" } }, field("Emoji", emoji), field("Name", name)),
      field("Color", sw),
      isAdmin() && (!existing || existing.owner_id === state.user.id) ? h("label", { class: "check" }, global, "Global: visible to all users") : null,
      canShare && editable ? h("div", { class: "field" }, "Share with other users",
        h("div", { class: "muted" }, "They see the bookmarks in this collection. Your bookmarks stay yours."),
        shareBox, h("div", { class: "row2", style: { gridTemplateColumns: "1fr auto auto" } }, shareUser, shareRole, h("button", { class: "btn", type: "button", onclick: addShare }, "Add"))) : null,
      err,
      h("div", { class: "modal-actions" },
        existing && editable ? h("button", { class: "btn danger", type: "button", onclick: async () => {
          if (await confirmBox("Delete collection", "The bookmarks stay; they are only removed from this collection.")) { removeBoard(existing); close(null); }
        } }, "Delete") : null,
        h("span", { class: "spacer" }),
        h("button", { class: "btn", type: "button", onclick: () => close() }, "Cancel"),
        editable ? h("button", { class: "btn primary", type: "submit" }, "Save") : null));
    if (!editable) form.querySelectorAll("input, button.swatch").forEach((el) => (el.disabled = true));
    setTimeout(() => name.focus(), 30);
    return form;
  });
}

// ---------- smart lists (saved searches) ----------
export function smartDialog({ existing = null, query = "" } = {}) {
  return openModal((close) => {
    const name = h("input", { value: existing?.name || "", required: true, maxlength: "60", placeholder: "e.g. Unread Python tutorials" });
    const q = h("input", { value: existing?.query || query, required: true, maxlength: "300", placeholder: "tag:python is:unread after:30d" });
    const form = h("form", { class: "modal-body", onsubmit: async (e) => {
      e.preventDefault();
      const item = { id: existing?.id || newSmartId(), name: name.value.trim(), query: q.value.trim() };
      if (!item.name || !item.query) return;
      await saveSmart(existing ? smart.lists.map((l) => (l.id === existing.id ? item : l)) : [...smart.lists, item]);
      close(item);
    } },
      h("h3", {}, existing ? "Edit smart list" : "New smart list"),
      h("div", { class: "muted" }, "A smart list is a saved search. It always shows the bookmarks that match right now."),
      field("Name", name), field("Search", q),
      h("div", { class: "modal-actions" },
        existing ? h("button", { class: "btn danger", type: "button", onclick: async () => {
          if (await confirmBox("Delete smart list", "Only the saved search is removed, never the bookmarks.")) { await saveSmart(smart.lists.filter((l) => l.id !== existing.id)); close(null); }
        } }, "Delete") : null,
        h("button", { class: "btn", type: "button", onclick: () => searchHelp() }, "Search help"),
        h("span", { class: "spacer" }),
        h("button", { class: "btn", type: "button", onclick: () => close() }, "Cancel"),
        h("button", { class: "btn primary", type: "submit" }, "Save")));
    setTimeout(() => name.focus(), 30);
    return form;
  });
}

export function searchHelp() {
  return openModal((close) => h("div", { class: "modal-body" },
    h("h3", {}, "Search"),
    h("div", { class: "muted" }, "Combine words and filters. Words search title, URL, notes, tags and the saved page text."),
    h("div", { class: "help-grid" }, HELP.map(([code, text]) => [h("code", {}, code), h("span", {}, text)])),
    h("div", { class: "modal-actions" }, h("span", { class: "spacer" }), h("button", { class: "btn primary", type: "button", onclick: () => close() }, "Close"))));
}

export async function leaveBoardDialog(board) {
  if (!(await confirmBox("Shared collection", `"${board.name}" is shared with you by ${board.owner_name || "another user"}. Stop seeing it? Their bookmarks stay theirs.`, "Stop seeing it"))) return;
  try { await api("DELETE", `/boards/${board.id}/membership`); await pull(); toast("Collection removed from your view"); } catch (_) { toast("Could not leave this collection", "error"); }
}

// ---------- move ----------
export function moveDialog(ids) {
  return openModal((close) => {
    const picker = categoryPicker(null, { none: "No category" });
    const sel = picker.select;
    const first = state.bookmarks.get(ids[0]);
    if (ids.length === 1 && first) sel.value = first.collection_id && state.categories.has(first.collection_id) ? first.collection_id : "";
    return h("form", { class: "modal-body", onsubmit: (e) => {
      e.preventDefault();
      const target = picker.get();
      updateBookmarks(ids, () => ({ collection_id: target }));
      toast(`Moved ${ids.length} bookmark${ids.length === 1 ? "" : "s"}`);
      close(true);
    } },
      h("h3", {}, `Move ${ids.length} bookmark${ids.length === 1 ? "" : "s"}`),
      field("Category", picker.el),
      h("div", { class: "modal-actions" },
        h("span", { class: "spacer" }),
        h("button", { class: "btn", type: "button", onclick: () => close() }, "Cancel"),
        h("button", { class: "btn primary", type: "submit" }, "Move")));
  });
}

export { normalizeUrl };
