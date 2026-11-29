// RSS/Atom feeds the server follows for you; new items become bookmarks.
import { api, errorText } from "./api.js";
import { categoryOptions, confirmBox, openModal } from "./dialogs.js";
import { pull } from "./state.js";
import { fmtDateTime, h, toast } from "./utils.js";

const ERRORS = {
  invalid_url: "Enter a web address starting with http:// or https://.",
  not_a_feed: "That address is not an RSS or Atom feed.",
  unsafe_feed: "That feed uses features that are not allowed.",
  blocked_address: "That address is private. The server only reads public feeds.",
  unreachable: "The feed could not be reached.",
  feed_exists: "You already follow this feed.",
  too_many_feeds: "You follow too many feeds.",
  host_not_found: "The host name could not be found.",
};
const say = (e) => ERRORS[e.detail] || (String(e.detail || "").startsWith("http_") ? `The site answered with error ${e.detail.slice(5)}.` : errorText(e));

export function openFeeds() {
  return openModal((close) => {
    const list = h("div", { class: "feed-list" });
    const err = h("div", { class: "err" });
    const url = h("input", { placeholder: "https://example.com/feed.xml", required: true, type: "url" });
    const tags = h("input", { placeholder: "Tags for every item (comma separated)" });
    const cat = h("select", {});
    categoryOptions(cat, null);
    const add = h("button", { class: "btn primary", type: "submit" }, "Follow feed");

    async function load() {
      try {
        const { feeds } = await api("GET", "/feeds");
        list.replaceChildren(...(feeds.length ? feeds.map(row) : [h("div", { class: "muted" }, "You do not follow any feeds yet. New items are checked about every 30 minutes.")]));
      } catch (e) { list.replaceChildren(h("div", { class: "err" }, say(e))); }
    }
    const row = (f) => {
      const on = h("input", { type: "checkbox", checked: f.enabled, title: "Check this feed", onchange: async () => { await api("PATCH", `/feeds/${f.id}`, { enabled: on.checked }).catch(() => (on.checked = !on.checked)); } });
      return h("div", { class: "feed-row" },
        on,
        h("div", { class: "grow" },
          h("strong", {}, f.title || f.url),
          h("div", { class: "muted ellipsis" }, f.url),
          f.tags.length ? h("div", { class: "muted" }, "Tags: " + f.tags.join(", ")) : null,
          f.last_error ? h("div", { class: "err" }, "Last check failed: " + (ERRORS[f.last_error] || f.last_error.replace(/_/g, " "))) : h("div", { class: "muted" }, f.last_checked_at ? "Checked " + fmtDateTime(f.last_checked_at) : "Not checked yet")),
        h("button", { class: "btn sm", type: "button", onclick: async (e) => {
          e.currentTarget.disabled = true;
          try { const r = await api("POST", `/feeds/${f.id}/refresh`); toast(r.added ? `${r.added} new bookmark${r.added === 1 ? "" : "s"}` : "Nothing new"); await pull(); } catch (x) { toast(say(x), "error"); }
          load();
        } }, "Check now"),
        h("button", { class: "btn sm danger", type: "button", onclick: async () => {
          if (await confirmBox("Stop following", "The bookmarks that came from this feed stay.", "Stop following")) { await api("DELETE", `/feeds/${f.id}`); load(); }
        } }, "Remove"));
    };

    const form = h("form", { class: "feed-add", onsubmit: async (e) => {
      e.preventDefault();
      err.textContent = "";
      add.disabled = true;
      add.textContent = "Checking…";
      try {
        await api("POST", "/feeds", { url: url.value.trim(), tags: tags.value.split(","), collection_id: cat.value || null });
        url.value = tags.value = "";
        toast("Feed added. New items appear in a moment.");
        setTimeout(pull, 2500);
        await load();
      } catch (ex) { err.textContent = say(ex); }
      add.disabled = false;
      add.textContent = "Follow feed";
    } },
      h("label", { class: "field" }, "Feed address", url),
      h("div", { class: "row2" }, h("label", { class: "field" }, "Tags", tags), h("label", { class: "field" }, "Category", cat)),
      err, h("div", { class: "modal-actions" }, h("span", { class: "spacer" }), add));
    load();
    return h("div", { class: "modal-body" },
      h("h3", {}, "RSS feeds"),
      h("div", { class: "muted" }, "The server checks your feeds and saves new items as unread bookmarks (the first check takes the 10 newest). Only public feeds can be followed."),
      list, form,
      h("div", { class: "modal-actions" }, h("span", { class: "spacer" }), h("button", { class: "btn", type: "button", onclick: () => close() }, "Close")));
  });
}
