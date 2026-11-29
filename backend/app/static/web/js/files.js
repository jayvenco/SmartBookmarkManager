// Notes and uploaded files (images, PDFs): helpers around the /ui/bookmarks/{id}/file endpoints.
import { ApiError } from "./api.js";
import { push } from "./state.js";

export const MAX_UPLOAD_MB = 25;
export const ACCEPT = "image/png,image/jpeg,image/gif,image/webp,application/pdf";
export const fileUrl = (id) => `/ui/bookmarks/${encodeURIComponent(id)}/file`;
export const kindOfFile = (file) => (file.type === "application/pdf" || /\.pdf$/i.test(file.name) ? "pdf" : "image");

export function fmtSize(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}

export const KIND_LABEL = { link: "Link", note: "Note", image: "Image", pdf: "PDF" };

/** Uploads the file once the bookmark exists on the server (the sync push may still be running). */
export async function uploadFile(id, file) {
  let last = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    await push();
    let res;
    try {
      res = await fetch(`${fileUrl(id)}?name=${encodeURIComponent(file.name)}`, { method: "PUT", headers: { "X-SBM": "1", "Content-Type": "application/octet-stream" }, body: file });
    } catch (_) { throw new ApiError(0, "offline"); }
    if (res.ok) return res.json();
    const data = await res.json().catch(() => ({}));
    last = new ApiError(res.status, typeof data.detail === "string" ? data.detail : "request_failed");
    if (res.status !== 404) break;
    await new Promise((r) => setTimeout(r, 400));
  }
  throw last;
}

export const UPLOAD_ERRORS = {
  file_too_large: `That file is larger than ${MAX_UPLOAD_MB} MB (the server limit may be lower).`,
  quota_exceeded: "Your storage quota on this server is full.",
  unsupported_file: "Only PNG, JPEG, GIF, WebP images and PDF files are supported.",
  offline: "Cannot reach the server.",
};
