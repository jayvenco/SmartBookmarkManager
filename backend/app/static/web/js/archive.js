// Readable copies of pages: saving, removing and the automatic-copy preference.
import { api } from "./api.js";
import { pull } from "./state.js";
import { toast } from "./utils.js";

export const prefs = { autoArchive: false, autoPreview: true, previewSource: "image", screenshots: false };

export async function loadPrefs() {
  try {
    const p = await api("GET", "/prefs");
    prefs.autoArchive = !!p.auto_archive;
    prefs.autoPreview = p.auto_preview !== false;
    prefs.previewSource = p.preview_source || "image";
    prefs.screenshots = !!p.screenshots_available;
  } catch (_) { /* keep defaults */ }
}

export async function setAutoArchive(enabled) {
  prefs.autoArchive = !!(await api("PUT", "/prefs", { auto_archive: enabled })).auto_archive;
}

const ERRORS = {
  blocked_address: "that address is private (the server only saves public pages)",
  unsupported_url: "only web pages can be saved",
  no_content: "no readable text found on the page",
  not_html: "the link is not a web page",
  unreachable: "the page could not be reached",
  too_many_redirects: "the page redirects too often",
  too_many_requests: "slow down a little",
  not_found: "bookmark not found",
};
const explain = (code) => ERRORS[code] || (code.startsWith("http_") ? `the site answered with error ${code.slice(5)}` : code.replace(/_/g, " "));

export async function saveCopy(id) {
  await pull(); // the server must know the bookmark first
  let error = null;
  try {
    const r = await api("POST", `/bookmarks/${id}/archive`);
    if (!r.ok) error = r.error;
  } catch (e) { error = e.detail || "request_failed"; }
  await pull();
  if (error) toast(`Could not save a copy: ${explain(error)}.`, "error");
  else toast("Readable copy saved");
  return !error;
}

export async function removeCopy(id) {
  try { await api("DELETE", `/bookmarks/${id}/archive`); } catch (_) { /* already gone */ }
  await pull();
  toast("Copy removed");
}

export async function setAutoPreview(enabled) {
  prefs.autoPreview = (await api("PUT", "/prefs", { auto_preview: enabled })).auto_preview !== false;
}

/** Fetches preview images for existing bookmarks in small batches; `onProgress(pending)` after each. */
export async function fetchPreviews(onProgress = () => {}) {
  await pull();
  for (let guard = 0; guard < 2000; guard++) {
    const r = await api("POST", "/previews/backfill");
    onProgress(r.pending);
    if (!r.pending || (!r.done && !r.failed)) break;
  }
  await pull();
}

export async function setPreviewSource(source) {
  prefs.previewSource = (await api("PUT", "/prefs", { preview_source: source })).preview_source;
}

const PREVIEW_ERRORS = {
  screenshots_not_configured: "no screenshot service is set up (an admin can add one in Settings)",
  service_unreachable: "the screenshot service is not reachable",
  blocked_address: "that address is private; screenshots are only taken of public pages",
  unsupported_url: "only web pages can be captured",
  no_image_found: "the page has no preview image",
  not_an_image: "the service did not return an image",
  image_too_large: "the screenshot is too large",
};
const sayPreview = (code) => PREVIEW_ERRORS[code] || (String(code).startsWith("service_http_") ? `the screenshot service answered with error ${code.slice(13)}` : String(code).replace(/_/g, " "));

/** Makes (or redoes) the preview of one bookmark from the page image or a screenshot. */
export async function makePreview(id, source) {
  await pull();
  let error = null;
  try {
    const r = await api("POST", `/bookmarks/${id}/preview`, { source });
    if (!r.ok) error = r.error;
  } catch (e) { error = e.detail || "request_failed"; }
  await pull();
  if (error) toast(`Could not make the preview: ${sayPreview(error)}.`, "error");
  else toast(source === "screenshot" ? "Screenshot saved as preview" : "Preview image saved");
  return !error;
}

export const sayScreenshotError = sayPreview;
