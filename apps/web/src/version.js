// A tab keeps running the code it was opened with, even after a new version is
// deployed. If that old code can no longer reach the backend (its address moved,
// say), the board would try to reconnect forever. So while a board isn't live, look
// for a newer version and load it. Nothing is lost: edits are kept in IndexedDB, and
// the new code sends them once it connects.
const CHECK_EVERY_MS = 15_000;
const TRIED = 'mirro.reloadedFor';

const entryScript = (doc) => doc.querySelector('script[type="module"][src]')?.getAttribute('src');

async function newerVersion() {
  const [res, api] = await Promise.all([fetch('/', { cache: 'no-store' }), fetch('/api/health', { cache: 'no-store' })]);
  // with the api down a reload can't open the board; staying put keeps it editable
  if (!res.ok || !api.ok) return null;
  const latest = entryScript(new DOMParser().parseFromString(await res.text(), 'text/html'));
  return latest && latest !== entryScript(document) ? latest : null;
}

// don't pull the page away mid-word or mid-drag; the next check will do
const busy = () => Boolean(document.activeElement?.matches('input, textarea') || document.querySelector('canvas:active'));

/** Reload into a newer version while `isLive()` is false. Returns a function that stops watching. */
export function reloadWhenStale(isLive) {
  const timer = setInterval(async () => {
    if (isLive() || !navigator.onLine || busy()) return;
    const latest = await newerVersion().catch(() => null);
    // once per version, so a half-finished deploy can't cause a reload loop
    if (!latest || isLive() || busy() || sessionStorage.getItem(TRIED) === latest) return;
    sessionStorage.setItem(TRIED, latest);
    location.reload();
  }, CHECK_EVERY_MS);
  return () => clearInterval(timer);
}
