// Export / import of personal settings (server preferences, smart lists, rules + this browser's look).
import { api } from "./api.js";
import { setView } from "./view.js";
import { applyText } from "./settings.js";
import { h, toast } from "./utils.js";

const TEXT_KEYS = ["font", "fs", "tagScale"];
const VIEW_KEYS = ["sort", "layout", "cardSize", "gap", "catColors", "hideUntagged", "notesLayout", "sidebar", "detail"];

export async function exportSettings() {
  const server = await api("GET", "/settings-export");
  const browser = { theme: document.documentElement.getAttribute("data-theme") || "midnight" };
  for (const k of [...VIEW_KEYS, ...TEXT_KEYS]) {
    try { const v = localStorage.getItem("sbm." + k); if (v != null) browser[k] = JSON.parse(v); } catch (_) { /* skip */ }
  }
  const blob = new Blob([JSON.stringify({ format: "sbm-settings", version: 1, exported_at: new Date().toISOString(), server, browser }, null, 2)], { type: "application/json" });
  const a = h("a", { href: URL.createObjectURL(blob), download: `sbm-settings-${new Date().toISOString().slice(0, 10)}.json` });
  document.body.append(a);
  a.click();
  a.remove();
  toast("Settings exported");
}

export function importSettings() {
  const input = h("input", { type: "file", accept: "application/json,.json" });
  input.addEventListener("change", async () => {
    const file = input.files[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (data.format !== "sbm-settings" || typeof data.server !== "object") throw new Error("format");
      await api("POST", "/settings-import", data.server);
      const b = data.browser || {};
      if (typeof b.theme === "string" && /^[a-z0-9-]{1,30}$/.test(b.theme)) {
        document.documentElement.setAttribute("data-theme", b.theme);
        try { localStorage.setItem("sbm.theme", b.theme); } catch (_) { /* private mode */ }
      }
      const patch = {};
      for (const k of VIEW_KEYS) if (k in b) patch[k] = b[k];
      setView(patch);
      applyText(Object.fromEntries(TEXT_KEYS.filter((k) => k in b).map((k) => [k, b[k]])));
      toast("Settings imported");
      setTimeout(() => location.reload(), 600);
    } catch (e) {
      toast(e.message === "format" || e instanceof SyntaxError ? "That is not a settings file from this app." : "Could not import the settings.", "error");
    }
  });
  input.click();
}
