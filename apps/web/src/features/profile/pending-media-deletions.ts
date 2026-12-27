// After a partial purge the post is absent from the library. Retain only its
// ID for the same owner, never an image, caption, signed request or token.
const changed = "orbit:media-deletions";
const temporary = new Map<string, string>();
const key = (profileId: string) => "orbit:media-deletions:" + profileId;

export function deletionSnapshot(profileId: string) {
  const name = key(profileId);
  const fallback = temporary.get(name);
  if (fallback !== undefined) return fallback;
  try {
    return localStorage.getItem(name) ?? "";
  } catch {
    return "";
  }
}

export function pendingIds(snapshot: string) {
  return snapshot.split(",").filter(id => /^[a-zA-Z0-9_-]{1,100}$/.test(id));
}

export function recordMediaDeletion(profileId: string, postId: string, incomplete: boolean) {
  const name = key(profileId);
  const ids = new Set(pendingIds(deletionSnapshot(profileId)));
  if (incomplete) ids.add(postId);
  else if (!ids.delete(postId)) return;
  const value = [...ids].join(",");
  try {
    if (value) localStorage.setItem(name, value);
    else localStorage.removeItem(name);
    temporary.delete(name);
  } catch {
    // Keep an explicit retry available in this tab if site storage is off.
    temporary.set(name, value);
  }
  window.dispatchEvent(new Event(changed));
}

export function watchDeletions(update: () => void) {
  window.addEventListener("storage", update);
  window.addEventListener(changed, update);
  return () => {
    window.removeEventListener("storage", update);
    window.removeEventListener(changed, update);
  };
}
