// Reader view of a saved copy, with highlights. All text is placed with text nodes only.
import { api } from "./api.js";
import { openModal } from "./dialogs.js";
import { getArchive } from "./offline.js";
import { fmtDateTime, h, icon, toast } from "./utils.js";

function withMarks(text, highlights) {
  const spans = [];
  for (const hl of highlights) {
    const i = text.indexOf(hl.text);
    if (i >= 0 && !spans.some((s) => i < s.end && i + hl.text.length > s.start)) spans.push({ start: i, end: i + hl.text.length, hl });
  }
  if (!spans.length) return [text];
  spans.sort((a, b) => a.start - b.start);
  const out = [];
  let at = 0;
  for (const s of spans) {
    if (s.start > at) out.push(text.slice(at, s.start));
    out.push(h("mark", { title: s.hl.note || "Highlight", dataset: { hid: s.hl.id } }, text.slice(s.start, s.end)));
    at = s.end;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

function renderBlocks(blocks, highlights) {
  const out = [];
  let list = null;
  blocks.forEach((b, i) => {
    if (b.t !== "li") list = null;
    const attrs = { dataset: { b: String(i) } };
    const body = b.t === "img" ? null : withMarks(b.x, highlights);
    if (b.t === "li") {
      if (!list) { list = h("ul", {}); out.push(list); }
      list.append(h("li", attrs, body));
    } else if (b.t === "img") {
      out.push(h("figure", {}, h("img", { src: b.src, alt: b.x, loading: "lazy", referrerpolicy: "no-referrer", onerror: (e) => e.target.closest("figure")?.remove() }), b.x ? h("figcaption", {}, b.x) : null));
    } else if (b.t === "pre") out.push(h("pre", attrs, h("code", {}, body)));
    else if (b.t === "quote") out.push(h("blockquote", attrs, body));
    else out.push(h(b.t === "p" ? "p" : b.t === "h1" ? "h2" : b.t === "h2" ? "h3" : "h4", attrs, body));
  });
  return out;
}

export async function openReader(b, { canHighlight = true } = {}) {
  let copy, highlights;
  try {
    [copy, { highlights }] = await Promise.all([getArchive(b.id), api("GET", `/bookmarks/${b.id}/highlights`).catch((e) => (e.status === 0 ? { highlights: [] } : Promise.reject(e)))]);
  } catch (_) {
    toast("There is no saved copy of this page yet.", "error");
    return;
  }
  let listener = null;
  const offlineNow = !navigator.onLine;
  return openModal((close) => {
    const article = h("article", { class: "reader-text" });
    const list = h("div", { class: "hl-list" });
    const bar = h("div", { class: "reader-bar muted" }, "Select text to highlight it.");
    let selected = "";

    const paint = () => {
      article.replaceChildren(...renderBlocks(copy.blocks, highlights));
      list.replaceChildren(...[
        highlights.length ? h("h4", {}, `Highlights (${highlights.length})`) : null,
        ...highlights.map((hl) => {
          const note = h("input", { value: hl.note, placeholder: "Add a note…", maxlength: "2000", disabled: !canHighlight });
          note.addEventListener("change", async () => { hl.note = note.value.trim(); await api("PATCH", `/highlights/${hl.id}`, { note: hl.note }).catch(() => toast("Could not save the note", "error")); });
          return h("div", { class: "hl-item" }, h("blockquote", {}, hl.text), note,
            canHighlight ? h("button", { class: "btn sm danger", type: "button", onclick: async () => {
              await api("DELETE", `/highlights/${hl.id}`).catch(() => {});
              highlights = highlights.filter((x) => x.id !== hl.id);
              paint();
            } }, "Remove") : null);
        })].filter(Boolean));
    };

    const highlightBtn = h("button", { class: "btn sm primary", type: "button", onclick: async () => {
      if (!selected) return;
      try {
        highlights.push(await api("POST", `/bookmarks/${b.id}/highlights`, { text: selected }));
        getSelection()?.removeAllRanges();
        paint();
      } catch (e) { toast(e.detail === "too_many_highlights" ? "That bookmark has too many highlights." : "Could not save the highlight.", "error"); }
    } }, icon("star", 13), "Highlight");

    const onSel = () => {
      const sel = getSelection();
      selected = "";
      if (sel && !sel.isCollapsed && sel.rangeCount) {
        const r = sel.getRangeAt(0);
        const a = (r.startContainer.nodeType === 3 ? r.startContainer.parentElement : r.startContainer)?.closest?.("[data-b]");
        const z = (r.endContainer.nodeType === 3 ? r.endContainer.parentElement : r.endContainer)?.closest?.("[data-b]");
        if (a && a === z && article.contains(a)) selected = sel.toString().split(/\s+/).filter(Boolean).join(" ").slice(0, 2000);
      }
      bar.replaceChildren(selected ? h("span", { class: "ellipsis" }, `“${selected.slice(0, 80)}${selected.length > 80 ? "…" : ""}”`) : "Select text inside one paragraph to highlight it.", selected && canHighlight ? highlightBtn : null);
    };
    document.addEventListener("selectionchange", onSel);
    paint();
    const wrap = h("div", { class: "modal-body reader" },
      h("div", { class: "reader-head" },
        h("div", { class: "grow" },
          h("h2", {}, copy.title || b.title || b.url),
          h("div", { class: "muted" }, [copy.site, `saved ${fmtDateTime(copy.saved_at)}`].filter(Boolean).join(" · "), " · ",
            h("a", { href: copy.url, target: "_blank", rel: "noopener noreferrer" }, "Open original"))),
        h("button", { class: "icon-btn", type: "button", title: "Close", onclick: () => close() }, icon("x"))),
      canHighlight && !offlineNow ? bar : null,
      article, list);
    listener = onSel;
    return wrap;
  }).finally(() => document.removeEventListener("selectionchange", listener));
}
