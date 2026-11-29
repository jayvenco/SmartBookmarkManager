// Rules: when a new bookmark matches a condition, apply actions (tags, category, collection, star...).
import { api } from "./api.js";
import { categoryOptions, openModal } from "./dialogs.js";
import { canAddToBoard, pull, state } from "./state.js";
import { h, toast } from "./utils.js";

const FIELDS = { domain: "the website", url: "the address", title: "the title", description: "the description", tag: "a tag", any: "any text" };
const OPS = { contains: "contains", equals: "is", starts_with: "starts with" };

function describe(r) {
  const acts = r.actions.map((a) => {
    if (a.type === "add_tag") return `add tag “${a.value}”`;
    if (a.type === "set_category") return `move to ${state.categories.get(a.value)?.name || "a category"}`;
    if (a.type === "add_board") return `add to ${state.boards.get(a.value)?.name || "a collection"}`;
    if (a.type === "set_status") return `mark as ${a.value}`;
    return a.type === "star" ? "star it" : "pin it";
  });
  return `When ${FIELDS[r.field]} ${OPS[r.op]} “${r.value}”: ${acts.join(", ")}.`;
}

export function openRules() {
  return openModal((close) => {
    let rules = [];
    const list = h("div", { class: "feed-list" });
    const err = h("div", { class: "err" });
    const save = async () => { rules = (await api("PUT", "/rules", { rules })).rules; paint(); };
    const paint = () => list.replaceChildren(...(rules.length ? rules.map((r, i) => h("div", { class: "feed-row" },
      h("input", { type: "checkbox", checked: r.enabled !== false, title: "Enabled", onchange: async (e) => { rules[i].enabled = e.target.checked; await save().catch(() => {}); } }),
      h("div", { class: "grow" }, r.name ? h("strong", {}, r.name) : null, h("div", {}, describe(r))),
      h("button", { class: "btn sm danger", type: "button", onclick: async () => { rules.splice(i, 1); await save(); } }, "Remove"))) : [h("div", { class: "muted" }, "No rules yet.")]));

    const field = h("select", {}, Object.entries(FIELDS).map(([k, v]) => h("option", { value: k }, v)));
    const op = h("select", {}, Object.entries(OPS).map(([k, v]) => h("option", { value: k }, v)));
    const value = h("input", { placeholder: "e.g. github.com", required: true });
    const tag = h("input", { placeholder: "Add tag" });
    const cat = h("select", {});
    categoryOptions(cat, null, { none: "Do not change category" });
    const board = h("select", {}, h("option", { value: "" }, "Do not add to a collection"), [...state.boards.values()].filter(canAddToBoard).map((b) => h("option", { value: b.id }, b.name)));
    const status = h("select", {}, h("option", { value: "" }, "Keep status"), ["unread", "reading", "read", "archived"].map((s) => h("option", { value: s }, "Mark as " + s)));
    const star = h("input", { type: "checkbox" }), pin = h("input", { type: "checkbox" });
    const form = h("form", { class: "feed-add", onsubmit: async (e) => {
      e.preventDefault();
      err.textContent = "";
      const actions = [];
      for (const t of tag.value.split(",").map((x) => x.trim()).filter(Boolean)) actions.push({ type: "add_tag", value: t });
      if (cat.value) actions.push({ type: "set_category", value: cat.value });
      if (board.value) actions.push({ type: "add_board", value: board.value });
      if (status.value) actions.push({ type: "set_status", value: status.value });
      if (star.checked) actions.push({ type: "star" });
      if (pin.checked) actions.push({ type: "pin" });
      if (!actions.length) { err.textContent = "Pick at least one action."; return; }
      rules.push({ id: "r" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), name: "", enabled: true, field: field.value, op: op.value, value: value.value.trim(), actions });
      try { await save(); value.value = tag.value = ""; star.checked = pin.checked = false; } catch (ex) { rules.pop(); err.textContent = "Could not save the rule."; }
    } },
      h("div", { class: "muted" }, "New rule: when a new bookmark’s…"),
      h("div", { class: "row3" }, field, op, value),
      h("div", { class: "muted" }, "…then:"),
      h("div", { class: "row2" }, tag, cat), h("div", { class: "row2" }, board, status),
      h("div", { class: "row2" }, h("label", { class: "check" }, star, "Star it"), h("label", { class: "check" }, pin, "Pin it")),
      err, h("div", { class: "modal-actions" }, h("span", { class: "spacer" }), h("button", { class: "btn primary", type: "submit" }, "Add rule")));
    api("GET", "/rules").then((r) => { rules = r.rules; paint(); }).catch(() => { err.textContent = "Could not load your rules."; });
    return h("div", { class: "modal-body" },
      h("h3", {}, "Rules"),
      h("div", { class: "muted" }, "Rules run once when a bookmark is created (by hand, from the extension or from a feed). They only add things; they never remove tags or change later edits."),
      list, form,
      h("div", { class: "modal-actions" },
        h("button", { class: "btn", type: "button", onclick: async () => { const r = await api("POST", "/rules/run"); await pull(); toast(r.changed ? `Rules changed ${r.changed} bookmark${r.changed === 1 ? "" : "s"}` : "No existing bookmark needed a change"); } }, "Run on existing bookmarks"),
        h("span", { class: "spacer" }), h("button", { class: "btn", type: "button", onclick: () => close() }, "Close")));
  });
}
