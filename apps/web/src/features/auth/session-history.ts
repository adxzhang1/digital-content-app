// Safari may restore a frozen document before Firebase has read changes from
// IndexedDB. This nonce signals a session boundary only. It never identifies a
// user or grants access, and lives only for the duration of a signed-in session.
const key = "orbit:session:v1";
const pending = "data-session-pending";

export type HistorySession = { uid: string; marker: string | null };

// The tab that actually completed sign-out can have an older marker if it
// missed a rapid sign-out and sign-in to the same UID between Firebase polls.
export function completeSignOut(page: Window) {
  try {
    page.localStorage.removeItem(key);
  } catch {
    // Storage restrictions must never prevent signing out of Firebase.
  }
}

export function recordSession(
  page: Window,
  previous: HistorySession | null,
  uid: string | undefined,
): HistorySession | null {
  if (!previous && !uid) return null;
  if (previous?.uid === uid) return previous;
  try {
    const storage = page.localStorage;
    let marker = storage.getItem(key);
    // Another tab may have already signed in again by the time the old
    // Firebase observer catches up. Never remove that newer session's marker.
    if (marker && marker === previous?.marker) {
      storage.removeItem(key);
      marker = null;
    }
    if (!uid) return null;
    if (!marker) {
      marker = page.crypto.randomUUID();
      storage.setItem(key, marker);
    }
    return { uid, marker };
  } catch {
    // Firebase may still work through IndexedDB with localStorage disabled.
    return uid ? { uid, marker: null } : null;
  }
}

function matches(page: Window, session: HistorySession) {
  try {
    return !!session.marker && page.localStorage.getItem(key) === session.marker;
  } catch {
    return false;
  }
}

export function guardSessionHistory(
  page: Window,
  rendered: () => HistorySession | null,
  currentUid: () => string | undefined,
  restart: () => void,
) {
  const root = page.document.documentElement;
  let snapshot: HistorySession | null = null;
  let restarting = false;

  function hide() {
    snapshot ??= rendered();
    if (!snapshot) return;
    // A React state update alone may not commit before the page is frozen.
    root.setAttribute(pending, "");
    for (const player of page.document.querySelectorAll<HTMLMediaElement>("video, audio")) {
      player.pause();
    }
  }

  function restore(event: PageTransitionEvent) {
    if (restarting) return;
    const saved = snapshot ?? (event.persisted ? rendered() : null);
    if (!saved) return;
    if (saved === rendered() && saved.uid === currentUid() && matches(page, saved)) {
      snapshot = null;
      root.removeAttribute(pending);
      return;
    }
    root.setAttribute(pending, "");
    restarting = true;
    restart();
  }

  const capture = { capture: true };
  page.addEventListener("pagehide", hide, capture);
  page.addEventListener("pageshow", restore, capture);
  return () => {
    page.removeEventListener("pagehide", hide, capture);
    page.removeEventListener("pageshow", restore, capture);
    root.removeAttribute(pending);
  };
}
