// Registers the service worker (needs HTTPS or localhost; on plain http the app simply works online).
export function registerServiceWorker() {
  if (!("serviceWorker" in navigator) || !window.isSecureContext) return;
  navigator.serviceWorker.register("/sw.js").catch(() => { /* optional */ });
}
