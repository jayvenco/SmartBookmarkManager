// Readable copies of pages: saving, removing and the automatic-copy preference.
import { api } from "./api.js";
import { pull } from "./state.js";
import { toast } from "./utils.js";

export const prefs = { autoArchive: false };

export async function loadPrefs() {
  try { prefs.autoArchive = !!(await api("GET", "/prefs")).auto_archive; } catch (_) { /* keep default */ }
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
