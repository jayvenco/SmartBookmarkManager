// Optional offline copy of your library on this device (IndexedDB) plus reader copies (Cache Storage).
// Off by default: it keeps your bookmarks on the device until you log out or switch it off.
import { api } from "./api.js";

const DB = "sbm-web";
const ARCHIVES = "sbm-archives";
const KEY = "sbm.offline";

export const offlineEnabled = () => { try { return localStorage.getItem(KEY) === "1"; } catch (_) { return false; } };

export async function setOffline(on) {
  try { localStorage.setItem(KEY, on ? "1" : "0"); } catch (_) { /* private mode */ }
  if (!on) await clearOffline();
}

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore("snap");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(mode, fn) {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const t = db.transaction("snap", mode);
      const req = fn(t.objectStore("snap"));
      t.oncomplete = () => resolve(req?.result);
      t.onerror = () => reject(t.error);
    });
  } finally { db.close(); }
}

/** Store a plain-data snapshot: { user, rev, epoch, bookmarks, categories, boards, usage }. */
export async function saveSnapshot(snap) {
  try { await tx("readwrite", (s) => s.put({ ...snap, at: Date.now() }, "state")); } catch (_) { /* quota or private mode: offline copy is best effort */ }
}

export async function loadSnapshot() {
  try { return (await tx("readonly", (s) => s.get("state"))) || null; } catch (_) { return null; }
}

export async function clearOffline() {
  try { await tx("readwrite", (s) => s.clear()); } catch (_) { /* nothing stored */ }
  try { await caches.delete(ARCHIVES); } catch (_) { /* no Cache Storage */ }
}

/** Download reader copies of the newest archived bookmarks so they can be read offline. */
export async function cacheArchives(bookmarks, limit = 150) {
  if (!("caches" in self)) return;
  try {
    const cache = await caches.open(ARCHIVES);
    const wanted = bookmarks.filter((b) => b.archived_at).sort((a, b) => b.archived_at - a.archived_at).slice(0, limit);
    for (const b of wanted) {
      const url = `/ui/bookmarks/${b.id}/archive`;
      const have = await cache.match(url);
      if (have && Number(have.headers.get("x-saved-at")) === b.archived_at) continue;
      const res = await fetch(url, { headers: { "X-SBM": "1" } });
      if (!res.ok) continue;
      const headers = new Headers(res.headers);
      headers.set("x-saved-at", String(b.archived_at));
      await cache.put(url, new Response(await res.blob(), { status: 200, headers }));
    }
  } catch (_) { /* offline copies are best effort */ }
}

/** Reader copy: from the server, or from the offline cache when the server cannot be reached. */
export async function getArchive(id) {
  try {
    return await api("GET", `/bookmarks/${id}/archive`);
  } catch (e) {
    if (e.status === 0 && "caches" in self) {
      const hit = await (await caches.open(ARCHIVES)).match(`/ui/bookmarks/${id}/archive`);
      if (hit) return hit.json();
    }
    throw e;
  }
}
