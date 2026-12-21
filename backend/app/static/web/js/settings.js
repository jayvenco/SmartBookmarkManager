import { ai, buildIndex, semError, semanticStatus, setAutoTag } from "./ai.js";
import { openFeeds } from "./feeds.js";
import { openRules } from "./rules.js";
import { fetchPreviews, prefs, sayScreenshotError, setAutoArchive, setAutoPreview, setPreviewSource } from "./archive.js";
import { clearOffline, offlineEnabled, setOffline, saveSnapshot } from "./offline.js";
import { aiProviderForm } from "./ai-admin.js";
import { api } from "./api.js";
import { openModal } from "./dialogs.js";
import { exportCsv, exportHtml, exportJson, openImporter } from "./importer.js";
import { exportSettings, importSettings } from "./settings-io.js";
import { snapshot, state } from "./state.js";
import { h, icon, saveStore, store, toast } from "./utils.js";

export const THEMES = [
  { id: "midnight", label: "Midnight", color: "#3b82f6" },
  { id: "daylight", label: "Daylight", color: "#f1f5f9" },
  { id: "ocean", label: "Ocean", color: "#14b8a6" },
  { id: "graphite", label: "Graphite", color: "#f59e0b" },
];

export function applyTheme(id) {
  document.documentElement.setAttribute("data-theme", id);
  try { localStorage.setItem("sbm.theme", id); } catch (_) {}
}

export const FONTS = [
  ["System default", 'system-ui, -apple-system, "Segoe UI", sans-serif'],
  ["Arial / Helvetica", 'Arial, Helvetica, sans-serif'],
  ["Verdana", 'Verdana, Geneva, sans-serif'],
  ["Trebuchet", '"Trebuchet MS", sans-serif'],
  ["Georgia (serif)", 'Georgia, "Times New Roman", serif'],
  ["Monospace", 'ui-monospace, "SF Mono", Menlo, Consolas, monospace'],
];
export const FONT_SIZES = [11, 12, 13, 14, 15, 16, 18];
export const TAG_SIZES = [["50%", 0.5], ["75%", 0.75], ["100%", 1]];

export function applyText({ font, fs, tagScale }) {
  const r = document.documentElement.style;
  if (font !== undefined) { r.setProperty("--font", font); saveStore("font", font); }
  if (fs !== undefined) { r.setProperty("--fs", fs + "px"); saveStore("fs", fs); }
  if (tagScale !== undefined) { r.setProperty("--tag-scale", String(tagScale)); saveStore("tagScale", tagScale); }
}

function textBox() {
  const font = h("select", { onchange: () => applyText({ font: font.value }) }, FONTS.map(([n, v]) => h("option", { value: v }, n)));
  font.value = store("font", FONTS[0][1]);
  const size = h("select", { onchange: () => applyText({ fs: Number(size.value) }) }, FONT_SIZES.map((n) => h("option", { value: String(n) }, n + " px" + (n === 13 ? " (default)" : ""))));
  size.value = String(store("fs", 13));
  const tags = h("select", { onchange: () => applyText({ tagScale: Number(tags.value) }) }, TAG_SIZES.map(([n, v]) => h("option", { value: String(v) }, n + (v === 0.5 ? " (default)" : ""))));
  tags.value = String(store("tagScale", 0.5));
  return h("div", { class: "field" }, "Text",
    h("div", { class: "row2" }, h("label", { class: "field" }, "Font", font), h("label", { class: "field" }, "Size", size)),
    h("label", { class: "field" }, "Tag size", tags));
}

function previewBox() {
  const info = h("span", { class: "muted" }, "Checking…");
  const go = h("button", { class: "btn sm", type: "button" }, "Fetch preview images");
  const refresh = async () => {
    try { const s = await api("GET", "/previews/status"); info.textContent = s.pending ? `${s.total - s.pending} of ${s.total} links have been checked.` : `All ${s.total} links have been checked.`; go.disabled = !s.pending; } catch (_) { info.textContent = ""; }
  };
  go.addEventListener("click", async () => {
    go.disabled = true;
    try { await fetchPreviews((pending) => { info.textContent = `Fetching… ${pending} left`; }); } catch (_) { info.textContent = "Stopped: the server could not be reached."; }
    await refresh();
  });
  const retry = h("button", { class: "btn sm", type: "button", onclick: async () => { const r = await api("POST", "/previews/retry").catch(() => ({ reset: 0 })); toast(r.reset ? `${r.reset} links will be tried again` : "Nothing to retry"); await refresh(); } }, "Retry failed ones");
  const mode = h("select", {},
    h("option", { value: "image" }, "Page image (og:image)"),
    h("option", { value: "screenshot", disabled: !prefs.screenshots }, prefs.screenshots ? "Screenshot of the page" : "Screenshot (needs a screenshot service)"),
    h("option", { value: "none" }, "Favicon only (nothing is downloaded)"));
  mode.value = !prefs.autoPreview ? "none" : prefs.previewSource === "screenshot" && prefs.screenshots ? "screenshot" : "image";
  mode.addEventListener("change", async () => {
    try {
      if (mode.value === "none") await setAutoPreview(false);
      else { await setAutoPreview(true); await setPreviewSource(mode.value); }
    } catch (_) { toast("Could not save", "error"); }
  });
  refresh();
  return h("div", { class: "field" }, "Preview images",
    h("div", { class: "note" }, "What new links get as the picture on their card. The server visits the page once. A screenshot falls back to the page image when the service is down."),
    mode,
    h("div", {}, info, " ", go, " ", retry),
    state.user.role === "admin" ? screenshotAdmin() : null);
}

function screenshotAdmin() {
  const url = h("input", { placeholder: "http://192.168.2.200:3000   or   http://host:8080/shot?url={url}" });
  const out = h("div", { class: "note" });
  api("GET", "/screenshot-settings").then((s) => { url.value = s.url; }).catch(() => {});
  const save = async () => { await api("PUT", "/screenshot-settings", { url: url.value.trim() }); };
  return h("div", { class: "field" }, "Screenshot service (admin)",
    h("div", { class: "note" }, "Screenshots need a browser, so they come from a separate service, for example a Browserless container (address like http://<unraid-ip>:3000) or any URL with {url} in it that returns an image."),
    url,
    h("div", {},
      h("button", { class: "btn sm", type: "button", onclick: async () => { try { await save(); out.textContent = "Saved. Reopen Settings to use it."; } catch (e) { out.textContent = e.detail === "invalid_service_url" ? "Enter an http:// or https:// address." : "Could not save."; } } }, "Save"), " ",
      h("button", { class: "btn sm", type: "button", onclick: async () => {
        out.textContent = "Testing…";
        try { await save(); const r = await api("POST", "/screenshot-test"); out.textContent = r.ok ? `Works (${Math.round(r.bytes / 1024)} KB image).` : `Failed: ${sayScreenshotError(r.error)}.`; } catch (e) { out.textContent = "Could not test."; }
      } }, "Save & test")),
    out);
}

function semanticBox() {
  const info = h("span", { class: "muted" }, "Checking…");
  const go = h("button", { class: "btn sm", type: "button" }, "Update index");
  const refresh = async () => {
    try { const s = await semanticStatus(); info.textContent = s.pending ? `${s.total - s.pending} of ${s.total} bookmarks indexed.` : `All ${s.total} bookmarks are indexed.`; go.disabled = !s.pending; } catch (_) { info.textContent = "Could not read the index status."; }
  };
  go.addEventListener("click", async () => {
    go.disabled = true;
    const err = await buildIndex((pending) => { info.textContent = `Indexing… ${pending} left`; });
    info.textContent = err ? `Stopped: ${semError(err)}.` : "";
    await refresh();
  });
  refresh();
  return h("div", { class: "field" }, "Semantic search", h("div", { class: "note" }, "Bookmark text (title, notes, summary, saved page text) is sent to the embedding provider you set up. New bookmarks are indexed automatically when you turned on automatic AI below."), h("div", {}, info, " ", go));
}

/** "Tag new bookmarks automatically": always shown, greyed out until a provider is complete, updates as the admin form saves. */
function autoTagRow(isAdmin) {
  const box = h("input", { type: "checkbox", checked: ai.autoTag, onchange: async () => { try { await setAutoTag(box.checked); } catch (_) { box.checked = !box.checked; } } });
  const hint = h("div", { class: "note" });
  const sync = () => {
    box.disabled = !ai.enabled;
    hint.textContent = ai.enabled ? "" : isAdmin ? "Off until a provider is complete: pick one below, enter its API key (or the local server URL and model) and press Save." : "Off until an admin sets up an AI provider.";
  };
  sync();
  const listen = () => { if (!box.isConnected) return window.removeEventListener("sbm-ai", listen); box.checked = ai.autoTag; sync(); };
  window.addEventListener("sbm-ai", listen);
  return h("label", { class: "field" }, "AI", h("span", {}, box, " Tag new bookmarks automatically (page text is sent to the AI provider)"), hint);
}

export async function openSettings({ onLogout }) {
  const adminForm = state.user.role === "admin" ? await aiProviderForm().catch(() => null) : null;
  return openModal((close) => {
    const current = document.documentElement.getAttribute("data-theme") || "midnight";
    const themeBox = h("div", { class: "swatches" });
    const paint = (sel) => themeBox.replaceChildren(...THEMES.map((t) =>
      h("button", { class: "theme-opt" + (t.id === sel ? " on" : ""), type: "button", onclick: () => { applyTheme(t.id); paint(t.id); } },
        h("i", { style: { background: t.color, border: "1px solid var(--border)" } }), t.label)));
    paint(current);
    return h("div", { class: "modal-body" },
      h("h3", {}, "Settings"),
      h("div", { class: "muted" }, `Signed in as ${state.user.username} (${state.user.role})`),
      h("label", { class: "field" }, "Theme", themeBox),
      textBox(),
      h("label", { class: "field" }, "Offline",
        (() => {
          const box = h("input", { type: "checkbox", checked: offlineEnabled(), onchange: async () => {
            await setOffline(box.checked);
            if (box.checked) { await saveSnapshot(snapshot()); toast("Offline copy saved on this device."); }
          } });
          return h("span", {}, box, " Keep an offline copy of my library on this device (read-only when the server is away). Removed when you log out. Opening the app without a connection also needs HTTPS or localhost.");
        })()),
      h("label", { class: "field" }, "Reader copies",
        (() => {
          const box = h("input", { type: "checkbox", checked: prefs.autoArchive, onchange: async () => { try { await setAutoArchive(box.checked); } catch (_) { box.checked = !box.checked; } } });
          return h("span", {}, box, " Save a readable copy of every new link on the server (public pages only)");
        })()),
      previewBox(),
      ai.semantic ? semanticBox() : null,
      autoTagRow(state.user.role === "admin"),
      adminForm,
      h("div", { class: "modal-actions" },
        h("button", { class: "btn", type: "button", onclick: () => { close(); openFeeds(); } }, "RSS feeds…"),
        h("button", { class: "btn", type: "button", onclick: () => { close(); openRules(); } }, "Rules…")),
      h("div", { class: "modal-actions" },
        h("button", { class: "btn", type: "button", onclick: () => { close(); openImporter(); } }, icon("upload"), "Import"),
        h("button", { class: "btn", type: "button", onclick: exportJson }, icon("download"), "JSON"),
        h("button", { class: "btn", type: "button", onclick: exportHtml }, icon("download"), "HTML"),
        h("button", { class: "btn", type: "button", onclick: exportCsv }, icon("download"), "CSV")),
      h("div", { class: "field" }, "Move settings to another browser or server",
        h("div", { class: "note" }, "Theme, view options, smart lists, rules and preferences. No bookmarks, keys or passwords. Import the file in the other browser after you log in."),
        h("div", { class: "modal-actions" },
          h("button", { class: "btn", type: "button", onclick: () => exportSettings().catch(() => toast("Could not export settings.", "error")) }, icon("download"), "Export settings"),
          h("button", { class: "btn", type: "button", onclick: importSettings }, icon("upload"), "Import settings"))),
      h("div", { class: "field" }, "Browser extension (Edge, Chrome, Brave)",
        h("div", { class: "note" }, "1. Download and unzip. 2. Open edge://extensions, enable Developer mode, click Load unpacked and pick the unzipped folder. 3. In the extension options enter this server's address and your login."),
        h("a", { class: "btn", href: "/ui/extension.zip", download: "smart-bookmark-extension.zip" }, icon("download"), "Download extension")),
      h("div", { class: "note" }, "Tokens for the browser extension, users and server settings are on the account page."),
      h("div", { class: "modal-actions" },
        h("a", { class: "btn", href: "/account" }, "Account & admin"),
        h("span", { class: "spacer" }),
        h("button", { class: "btn danger", type: "button", onclick: async () => { await api("POST", "/logout").catch(() => {}); await clearOffline(); close(); onLogout(); } }, icon("logout"), "Log out"),
        h("button", { class: "btn primary", type: "button", onclick: () => close() }, "Done")));
  });
}

export { saveStore };
