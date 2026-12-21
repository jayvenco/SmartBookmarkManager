// AI features (server-side): status, auto-tag opt-in and tagging by hand.
import { api } from "./api.js";
import { pull, state } from "./state.js";
import { toast } from "./utils.js";

export const ai = { enabled: false, autoTag: false, provider: "none", summaries: false, semantic: false };

export async function loadAi() {
  try {
    const s = await api("GET", "/ai-status");
    Object.assign(ai, { enabled: s.enabled, autoTag: s.auto_tag, provider: s.provider, summaries: !!s.summaries, semantic: !!s.semantic });
  } catch (_) {
    ai.enabled = false;
  }
  window.dispatchEvent(new Event("sbm-ai"));
}

export async function setAutoTag(enabled) {
  const r = await api("PUT", "/ai-auto-tag", { enabled });
  ai.autoTag = r.auto_tag;
}

const ERRORS = {
  ai_not_configured: "AI is not set up on this server.",
  no_content: "no page text to work with",
  provider_unreachable: "the AI provider is not reachable",
  provider_bad_response: "the AI answered in an unexpected format",
  not_found: "bookmark not found",
};
const explain = (code) => ERRORS[code] || (code.startsWith("provider_http_") ? `the AI provider refused the request (${code.slice(14)})` : code.replace(/_/g, " "));

/** Tags bookmarks one at a time (each call can take a while), then refreshes the library. */
export async function tagBookmarks(ids, onProgress = () => {}) {
  await pull(); // push unsaved edits first so the server knows the bookmarks
  let done = 0, failed = null;
  for (const id of ids) {
    onProgress(done, ids.length);
    try {
      const { results } = await api("POST", "/ai/tag", { ids: [id] });
      if (!results[0].ok) failed = failed || results[0].error;
    } catch (e) {
      failed = failed || e.detail || "request_failed";
      if (e.status === 429 || e.status === 409) break;
    }
    done++;
  }
  await pull();
  if (failed) toast(`AI tagging: ${explain(failed)}.`, "error");
  else toast(ids.length === 1 ? "Tags updated" : `${ids.length} bookmarks tagged`);
  return !failed;
}

/** Writes (or with clear=true removes) the AI summary of one bookmark. */
export async function summarizeBookmark(id, clear = false) {
  await pull();
  let error = null;
  try {
    const { results } = await api("POST", "/ai/summarize", { ids: [id], clear });
    if (!results[0].ok) error = results[0].error;
  } catch (e) {
    error = e.detail || "request_failed";
  }
  await pull();
  if (error) toast(`AI summary: ${explain(error)}.`, "error");
  else toast(clear ? "Summary removed" : "Summary written");
  return !error;
}

export const hasUnknown = (ids) => ids.some((id) => !state.bookmarks.has(id));

// ---------- semantic search ----------
const SEM_ERRORS = { provider_unreachable: "the embedding server is not reachable", provider_bad_response: "the embedding server answered in an unexpected format", embeddings_not_configured: "semantic search is not set up", too_many_requests: "slow down a little" };
export const semError = (code) => SEM_ERRORS[code] || (String(code).startsWith("provider_http_") ? `the embedding provider refused the request (${code.slice(14)})` : String(code).replace(/_/g, " "));

export async function semanticSearch(q) {
  return (await api("GET", "/semantic?q=" + encodeURIComponent(q))).hits;
}

const relatedCache = new Map(); // id -> { at, hits }
export async function relatedTo(id) {
  const hit = relatedCache.get(id);
  if (hit && Date.now() - hit.at < 60000) return hit.hits;
  const hits = (await api("GET", `/bookmarks/${id}/related`)).hits;
  relatedCache.set(id, { at: Date.now(), hits });
  return hits;
}

export const semanticStatus = () => api("GET", "/semantic/status");

/** Indexes the user's bookmarks in batches; `onProgress(pending)` after each batch. Returns an error code or null. */
export async function buildIndex(onProgress = () => {}) {
  await pull();
  for (let guard = 0; guard < 500; guard++) {
    const r = await api("POST", "/semantic/index");
    if (!r.ok) return r.error;
    onProgress(r.pending);
    if (!r.pending || !r.done) return null;
  }
  return null;
}
