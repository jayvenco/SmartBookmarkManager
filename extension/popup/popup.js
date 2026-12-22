import { createChipInput } from "../lib/chips.js";
import { getConfig, setConfig } from "../lib/config.js";
import { allTags, canEdit, deleteBookmark, findByUrl, flattenCollections, listBookmarks, listCollections, saveBookmark, saveCollection, toUrl } from "../lib/store.js";

const $ = (id) => document.getElementById(id);
const NEW = "__new__";
const params = new URLSearchParams(location.search);
const isWindow = params.has("url"); // opened from the context menu instead of the toolbar

let existing = null;
let editable = true;
let chips;

/** New-tab pages and extension pages are not something to bookmark: start with an empty address instead. */
const isBlankPage = (url) => !url || /^(about|chrome-extension|extension):|^(edge|chrome):\/\/newtab/i.test(url);

async function currentPage() {
  if (isWindow) return { url: params.get("url"), title: params.get("title") || params.get("url") };
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const url = tab?.url || "";
  return isBlankPage(url) ? { url: "", title: "" } : { url, title: tab.title || url };
}

function fillCollections(collections, selected) {
  const sel = $("collection");
  sel.replaceChildren(new Option("— No category —", ""));
  for (const c of flattenCollections(collections)) sel.append(new Option("  ".repeat(c.depth) + c.name, c.id));
  sel.append(new Option("+ New category…", NEW));
  sel.value = selected && collections.some((c) => c.id === selected) ? selected : "";
}

async function init() {
  const cfg = await getConfig();
  if (!cfg.token) {
    $("setup").classList.remove("hidden");
    $("open-options").addEventListener("click", () => chrome.runtime.openOptionsPage());
    return;
  }
  $("form").classList.remove("hidden");

  const page = await currentPage();
  const [bookmarks, collections] = await Promise.all([listBookmarks(), listCollections()]);
  chips = createChipInput($("tags"), { suggestions: allTags(bookmarks).map(([t]) => t), onEnterEmpty: save });

  $("url").value = page.url;
  fillCollections(collections, cfg.lastCollection);
  await adopt(page.url, page.title);
  const first = page.url ? $("title") : $("url");
  first.focus();
  first.select();
}

/** Show the bookmark that already has this address, or a fresh form for a new one. */
async function adopt(url, pageTitle = "") {
  const found = url ? await findByUrl(url) : null;
  if (!found && existing) {
    // Moving away from a stored bookmark: do not carry its details over to another address.
    $("title").value = $("notes").value = "";
    chips.set([]);
  }
  existing = found;
  editable = found ? await canEdit(found) : true;
  if (found) {
    $("title").value = found.title;
    $("notes").value = found.notes || "";
    chips.set(found.tags || []);
    $("collection").value = found.collection_id || "";
  } else if (pageTitle) {
    $("title").value = pageTitle;
  }
  $("existing-note").classList.toggle("hidden", !found);
  $("delete").classList.toggle("hidden", !(found && editable));
  $("readonly-note").classList.toggle("hidden", editable);
  // The address stays usable so another link can still be added.
  for (const el of $("form").querySelectorAll("input:not(#url), select, textarea, #save")) el.disabled = !editable;
}

$("url").addEventListener("change", () => adopt(toUrl($("url").value)));

$("collection").addEventListener("change", (e) => {
  const isNew = e.target.value === NEW;
  $("new-collection").classList.toggle("hidden", !isNew);
  if (isNew) $("new-collection").focus();
});

async function save() {
  $("error").textContent = "";
  const typed = toUrl($("url").value);
  if (!typed) {
    $("error").textContent = "Enter a web address, such as https://example.com.";
    $("url").focus();
    return;
  }
  // Enter can beat the change event: match the typed address before saving.
  if ((await findByUrl(typed))?.id !== existing?.id) {
    await adopt(typed);
    if (existing) return;
  }
  if (!editable) return;
  const url = existing?.url || typed;
  try {
    let collectionId = $("collection").value || null;
    if (collectionId === NEW) {
      const name = $("new-collection").value.trim();
      if (!name) {
        $("error").textContent = "Enter a name for the new category.";
        $("new-collection").focus();
        return;
      }
      collectionId = (await saveCollection({ name })).id;
    }
    await saveBookmark(
      { url, title: $("title").value.trim() || url, tags: chips.get(), collection_id: collectionId, notes: $("notes").value.trim() },
      existing
    );
    await setConfig({ lastCollection: collectionId });
    close();
  } catch (e) {
    $("error").textContent = String(e.message || e);
  }
}

$("form").addEventListener("submit", (e) => {
  e.preventDefault();
  save();
});
$("form").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    save();
  } else if (e.key === "Enter" && (e.target.id === "title" || e.target.id === "url")) {
    e.preventDefault();
    save();
  }
});
$("delete").addEventListener("click", async () => {
  if (existing && editable) {
    await deleteBookmark(existing);
    close();
  }
});
$("manager").addEventListener("click", () => {
  chrome.tabs.create({ url: chrome.runtime.getURL("manager/manager.html") });
  close();
});

init();
