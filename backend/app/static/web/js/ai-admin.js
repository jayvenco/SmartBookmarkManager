import { loadAi } from "./ai.js";
import { api } from "./api.js";
import { h } from "./utils.js";

// Admin form for the AI provider (Claude, OpenAI/GPT or a local OpenAI-compatible server such as Ollama).
// Keys are write-only: the server only says whether one is stored.
const CLAUDE_MODELS = [
  ["claude-haiku-5-5", "Claude Haiku 5.5 (fast, cheapest)"],
  ["claude-sonnet-5-5", "Claude Sonnet 5.5"],
  ["claude-opus-5-5", "Claude Opus 5.5"],
  ["claude-fable-5-2", "Claude Fable 5.2"],
];
const OPENAI_MODELS = [
  ["gpt-5-mini", "GPT-5 mini"],
  ["gpt-5-nano", "GPT-5 nano (cheapest)"],
  ["gpt-5", "GPT-5"],
  ["gpt-4.1-mini", "GPT-4.1 mini"],
  ["gpt-4.1", "GPT-4.1"],
  ["gpt-4o-mini", "GPT-4o mini"],
  ["gpt-4o", "GPT-4o"],
];
const OTHER = "__other__";

/** Dropdown of known models plus "Other…" for any model id. Reads like an input: `.value`. */
function modelPicker(current, models) {
  const select = h("select", {}, models.map(([id, label]) => h("option", { value: id }, label)), h("option", { value: OTHER }, "Other…"));
  const custom = h("input", { class: "hidden", placeholder: "model id" });
  const known = models.some(([id]) => id === current);
  select.value = known ? current : current ? OTHER : models[0][0];
  if (select.value === OTHER) { custom.value = current || ""; custom.classList.remove("hidden"); }
  select.addEventListener("change", () => { custom.classList.toggle("hidden", select.value !== OTHER); if (select.value === OTHER) custom.focus(); });
  const box = h("div", { class: "cat-picker" }, select, custom);
  Object.defineProperty(box, "value", { get: () => (select.value === OTHER ? custom.value.trim() : select.value) });
  return box;
}

/** Number input value kept inside the server limits (empty or out of range falls back instead of failing the save). */
const clamp = (input, min, max, fallback) => { const n = Math.round(Number(input.value)); return Number.isFinite(n) && input.value.trim() !== "" ? Math.min(max, Math.max(min, n)) : fallback; };

export async function aiProviderForm() {
  const s = await api("GET", "/ai-settings");
  const field = (label, input, hint) => h("label", { class: "field" }, label, input, hint ? h("span", { class: "note" }, hint) : null);
  const secret = (isSet, placeholder) => h("input", { type: "password", autocomplete: "off", placeholder: isSet ? "Key is stored (leave empty to keep it)" : placeholder });
  const provider = h("select", {}, [["none", "Off"], ["claude", "Claude (Anthropic)"], ["openai", "OpenAI (GPT)"], ["local", "Local server (Ollama, LM Studio, ...)"]].map(([v, t]) => h("option", { value: v }, t)));
  provider.value = s.provider;
  const claudeModel = modelPicker(s.claude_model, CLAUDE_MODELS);
  const claudeKey = secret(s.claude_key_set, "sk-ant-...");
  const openaiModel = modelPicker(s.openai_model, OPENAI_MODELS);
  const openaiKey = secret(s.openai_key_set, "sk-...");
  const localUrl = h("input", { value: s.local_url, placeholder: "http://192.168.1.10:11434/v1" });
  const localModel = h("input", { value: s.local_model, placeholder: "llama3.1" });
  const localKey = secret(s.local_key_set, "Optional");
  const maxChars = h("input", { type: "number", min: "500", max: "30000", value: String(s.max_chars) });
  const language = h("input", { value: s.language });
  const embedProvider = h("select", {}, [["none", "Off"], ["openai", "OpenAI"], ["local", "Local server (same URL as above)"]].map(([v, t]) => h("option", { value: v }, t)));
  embedProvider.value = s.embed_provider;
  const embedModel = h("input", { value: s.embed_model, placeholder: "text-embedding-3-small  or  nomic-embed-text" });
  const summaries = h("input", { type: "checkbox", checked: s.summaries });
  const timeout = h("input", { type: "number", min: "5", max: "300", value: String(s.timeout) });
  const out = h("div", { class: "note" });

  const groups = {
    claude: h("div", { class: "grid-gap" }, field("Claude model", claudeModel), field("Claude API key", claudeKey, "Stays on this server.")),
    openai: h("div", { class: "grid-gap" }, field("OpenAI model", openaiModel), field("OpenAI API key", openaiKey, "Stays on this server.")),
    local: h("div", { class: "grid-gap" },
      field("Server URL (OpenAI-compatible, ending in /v1)", localUrl, "Ollama: http://<host>:11434/v1. Must be reachable from the server container."),
      field("Model", localModel), field("API key", localKey)),
  };
  const show = () => { for (const [k, el] of Object.entries(groups)) el.classList.toggle("hidden", k !== provider.value); };
  provider.addEventListener("change", show);
  show();

  const body = (extra = {}) => {
    const b = {
      provider: provider.value, claude_model: claudeModel.value, openai_model: openaiModel.value, local_url: localUrl.value, local_model: localModel.value,
      max_chars: clamp(maxChars, 500, 30000, 6000), language: language.value.trim() || "english", timeout: clamp(timeout, 5, 300, 30), summaries: summaries.checked, embed_provider: embedProvider.value, embed_model: embedModel.value.trim(), ...extra,
    };
    if (claudeKey.value.trim()) b.claude_key = claudeKey.value.trim();
    if (openaiKey.value.trim()) b.openai_key = openaiKey.value.trim();
    if (localKey.value.trim()) b.local_key = localKey.value.trim();
    return b;
  };
  const save = async () => {
    const r = await api("PUT", "/ai-settings", body());
    claudeKey.value = openaiKey.value = localKey.value = "";
    await loadAi();
    return await api("GET", "/ai-settings"); // what the server really stored
  };
  const describe = (r) => {
    if (r.enabled) return `Saved. AI is on (${r.provider}, ${r[r.provider + "_model"]}). You can now turn on automatic tagging above.`;
    if (r.provider === "none") return "Saved. The provider is Off, so AI stays off.";
    const need = r.provider === "local" ? "a server URL and model" : `a ${r.provider === "claude" ? "Claude" : "OpenAI"} API key`;
    return `Saved (${r.provider}), but AI stays off until you enter ${need}.`;
  };
  const fail = (e) => { out.textContent = e.detail === "invalid_local_url" ? "The server URL must start with http:// or https://." : `Could not save (${e.fields || e.detail || e.message || "error"}).`; };

  return h("div", { class: "field" }, "AI provider",
    h("div", { class: "note" }, "Used to suggest tags. Page text is sent to the provider you pick; with a local server it stays on your network."),
    field("Provider", provider), groups.claude, groups.openai, groups.local,
    field("Page text sent to the model (characters)", maxChars, "Lower is cheaper and faster."),
    field("Tag language", language), field("Timeout (seconds)", timeout),
    field("Semantic search (embeddings)", embedProvider, "Finds bookmarks by meaning. Claude has no embeddings, so pick OpenAI (uses the OpenAI key) or a local server (uses the local URL and key)."),
    field("Embedding model", embedModel, "Leave empty for OpenAI's default. Ollama: pull a model such as nomic-embed-text first."),
    h("label", { class: "field" }, "Summaries", h("span", {}, summaries, " Also write a short summary of each bookmark (extra AI cost; off by default). Shown in the detail panel and searchable.")),
    h("div", { class: "modal-actions" },
      h("button", { class: "btn primary", type: "button", onclick: async () => {
        out.textContent = "Saving...";
        try { out.textContent = describe(await save()); } catch (e) { fail(e); }
      } }, "Save"),
      h("button", { class: "btn", type: "button", onclick: async () => {
        out.textContent = "Saving and testing...";
        try {
          await save();
          const r = await api("POST", "/ai-test");
          out.textContent = r.ok ? `Works. The model answered: ${r.reply}` : `Failed: ${r.error.replace(/_/g, " ")}`;
        } catch (e) { fail(e); }
      } }, "Save & test"),
      ...["claude", "openai", "local"].filter((p) => s[p + "_key_set"]).map((p) =>
        h("button", { class: "btn", type: "button", onclick: async () => { await api("PUT", "/ai-settings", body({ [p + "_key"]: "" })); await loadAi(); out.textContent = `Stored ${p} key removed.`; } }, `Remove ${p} key`))),
    out);
}
