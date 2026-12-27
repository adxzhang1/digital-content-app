"use client";

import { useMemo, useSyncExternalStore } from "react";

type Muted = ReadonlyMap<string, string>;
const empty: Muted = new Map();
const limit = 200;
const unavailable = "Your browser couldn’t save muted creators on this device.";
const serverSnapshot = () => empty;

function validEntry(id: unknown, handle: unknown) {
  return typeof id === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(id)
    && typeof handle === "string" && /^[a-z0-9-]{1,32}$/.test(handle);
}

function decode(raw: string | null): Muted {
  // Bound parse work even if another script or browser extension wrote the key.
  if (!raw || raw.length > 32_768) return empty;
  try {
    const entries: unknown = JSON.parse(raw);
    if (!Array.isArray(entries)) return empty;
    const list = new Map<string, string>();
    for (const pair of entries.slice(0, limit)) {
      if (Array.isArray(pair) && pair.length === 2 && validEntry(pair[0], pair[1])) {
        list.set(pair[0], pair[1]);
      }
    }
    return list.size ? list : empty;
  } catch {
    return empty;
  }
}

export function mutedCreatorsStore(userId?: string) {
  const key = "orbit:muted:v1:" + (userId ? "user:" + userId : "guest");
  const changed = key + ":change";
  let previous: string | null = null;
  let cached = empty;

  function read() {
    const raw = window.localStorage.getItem(key);
    if (raw !== previous) {
      previous = raw;
      cached = decode(raw);
    }
    return cached;
  }

  function update(profileId: string, handle?: string) {
    // Read again for every edit so a stale menu can't undo another tab's changes.
    let current: Muted;
    try {
      current = read();
    } catch {
      throw new Error(unavailable);
    }
    if (current.get(profileId) === handle) return;
    const next = new Map(current);
    if (handle === undefined) next.delete(profileId);
    else {
      if (!next.has(profileId) && next.size >= limit) {
        throw new Error("You can mute up to 200 creators. Unmute someone in More to make room.");
      }
      next.set(profileId, handle);
    }
    try {
      if (next.size) window.localStorage.setItem(key, JSON.stringify([...next]));
      else window.localStorage.removeItem(key);
    } catch {
      throw new Error(unavailable);
    }
    // Browsers deliver storage events to other tabs only.
    window.dispatchEvent(new Event(changed));
  }

  return {
    getSnapshot() {
      try {
        return read();
      } catch {
        return cached;
      }
    },
    subscribe(refresh: () => void) {
      const onStorage = (event: StorageEvent) => {
        if (event.key === key || event.key === null) refresh();
      };
      window.addEventListener("storage", onStorage);
      window.addEventListener(changed, refresh);
      return () => {
        window.removeEventListener("storage", onStorage);
        window.removeEventListener(changed, refresh);
      };
    },
    mute(profileId: string, username: string) {
      if (!validEntry(profileId, username)) throw new Error("This creator couldn’t be muted.");
      update(profileId, username);
    },
    unmute(profileId: string) {
      update(profileId);
    },
  };
}

export function useMutedCreators(userId?: string) {
  const store = useMemo(() => mutedCreatorsStore(userId), [userId]);
  const muted = useSyncExternalStore(store.subscribe, store.getSnapshot, serverSnapshot);
  return { muted, mute: store.mute, unmute: store.unmute };
}
