// Preview images live on the server (Bearer-only). Fetch them once, keep them in Cache Storage and hand out blob URLs.
import { getConfig } from "./config.js";

const urls = new Map(); // key -> blob URL (this page only)
const CACHE = "sbm-previews";

/** Resolves to an object URL for the bookmark's server preview, or "" when there is none. */
export async function previewUrl(b) {
  if (!(b.preview_at > 0)) return "";
  const key = `${b.id}?v=${b.preview_at}`;
  if (urls.has(key)) return urls.get(key);
  const p = load(b, key).catch(() => "");
  urls.set(key, p);
  return p;
}

async function load(b, key) {
  const { serverUrl, token } = await getConfig();
  if (!serverUrl || !token) return "";
  const cache = await caches.open(CACHE);
  const cacheKey = new Request(`https://previews.invalid/${key}`);
  let res = await cache.match(cacheKey);
  if (!res) {
    const r = await fetch(`${serverUrl}/api/v1/bookmarks/${encodeURIComponent(b.id)}/preview`, { headers: { Authorization: `Bearer ${token}` } });
    if (!r.ok) return "";
    await cache.put(cacheKey, r.clone());
    res = r;
  }
  return URL.createObjectURL(await res.blob());
}

/** Drops cached images of previews that no longer exist (called after a sync). */
export async function prunePreviews(bookmarks) {
  try {
    const keep = new Set(bookmarks.filter((b) => b.preview_at > 0).map((b) => `https://previews.invalid/${b.id}?v=${b.preview_at}`));
    const cache = await caches.open(CACHE);
    for (const req of await cache.keys()) if (!keep.has(req.url)) await cache.delete(req);
  } catch (_) { /* not critical */ }
}
