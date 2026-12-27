// A post may disappear from the library before the server can confirm the
// purge. Retain only the ID and confirmation state for this owner.
const changed = "orbit:media-deletions";
const temporary = new Map<string, string>();
const key = (profileId: string) => "orbit:media-deletions:" + profileId;
type Reminder = "unconfirmed" | "incomplete";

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

export function pendingDeletions(snapshot: string) {
  const reminders = new Map<string, Reminder>();
  // Legacy bare IDs represent confirmed withdrawals with incomplete purges.
  // A leading ? is outside the ID alphabet and denotes no receipt yet.
  for (const entry of snapshot.split(",")) {
    const match = /^(\??)([a-zA-Z0-9_-]{1,100})$/.exec(entry);
    if (match) reminders.set(match[2], match[1] ? "unconfirmed" : "incomplete");
  }
  return reminders;
}

export function recordMediaDeletion(profileId: string, postId: string, status: Reminder | "clear") {
  const name = key(profileId);
  const entries = pendingDeletions(deletionSnapshot(profileId));
  if (status === "clear") {
    if (!entries.delete(postId)) return;
  } else {
    // Retrying should never downgrade a confirmed withdrawal.
    if (status === "unconfirmed" && entries.has(postId)) return;
    entries.set(postId, status);
  }
  const value = [...entries].map(([id, state]) => state === "incomplete" ? id : "?" + id).join(",");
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
