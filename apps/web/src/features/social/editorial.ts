"use client";

import { useSyncExternalStore } from "react";
import type { Comment } from "./social-api";

type LocalPost = { liked?: boolean; saved?: boolean; comments?: Comment[] };
type Collection = Record<string, LocalPost>;
const event = "orbit:editorial-change";
const empty: Collection = {};
const storageKey = (userId?: string) => "orbit:editorial:v1:" + (userId ?? "guest");

export function postLink(username: string, id: string) {
  return id.startsWith("orbit-")
    ? "/?post=" + encodeURIComponent(id)
    : "/profiles/" + encodeURIComponent(username) + "/posts/" + encodeURIComponent(id) + "/";
}

function subscribe(refresh: () => void) {
  window.addEventListener("storage", refresh);
  window.addEventListener(event, refresh);
  return () => {
    window.removeEventListener("storage", refresh);
    window.removeEventListener(event, refresh);
  };
}

function validNote(item: Comment) {
  return item && typeof item.body === "string" && typeof item.commentId === "string"
    && item.displayName === "You" && typeof item.createdAt === "string";
}

function parse(raw: string): Collection {
  const state: Collection = {};
  try {
    const records = JSON.parse(raw);
    for (const [id, item] of Object.entries<LocalPost>(records)) {
      if (!id.startsWith("orbit-") || !item) continue;
      state[id] = {
        liked: item.liked === true,
        saved: item.saved === true,
        comments: Array.isArray(item.comments) ? item.comments.filter(validNote) : [],
      };
    }
  } catch {
    return empty;
  }
  return state;
}

// Every visible creator and post shares the parsed snapshot for this account.
const cache = new Map<string, { raw: string; state: Collection }>();

function snapshot(key: string) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return empty;
    const previous = cache.get(key);
    if (previous?.raw === raw) return previous.state;
    const state = parse(raw);
    cache.set(key, { raw, state });
    return state;
  } catch {
    return empty;
  }
}

function persist(key: string, next: Collection) {
  try {
    localStorage.setItem(key, JSON.stringify(next));
  } catch {
    throw new Error("Your browser couldn’t save this on your device.");
  }
  window.dispatchEvent(new Event(event));
}

// Import only the selected bookmark/follow flags in one write. Copying whole
// guest objects would expose notes and replace the signed-in reader's likes.
export function copyGuestSaves(userId: string, ids: string[]) {
  if (!userId || storageKey(userId) === storageKey()) return [];
  const key = storageKey(userId);
  const guest = snapshot(storageKey());
  const next = { ...snapshot(key) };
  const copied: string[] = [];
  for (const id of ids) {
    if (!id.startsWith("orbit-") || !guest[id]?.saved || next[id]?.saved) continue;
    next[id] = { ...next[id], saved: true };
    copied.push(id);
  }
  if (copied.length) persist(key, next);
  return copied;
}

// Orbit Originals are browser-only. Each account has its own collection.
export function useEditorial(userId?: string) {
  const key = storageKey(userId);
  const collection = useSyncExternalStore(subscribe, () => snapshot(key), () => empty);
  return {
    collection,
    update(id: string, patch: Partial<LocalPost>) {
      if (!id.startsWith("orbit-")) throw new Error("Expected an editorial post or creator.");
      const state = snapshot(key);
      persist(key, { ...state, [id]: { ...state[id], ...patch } });
    },
  };
}
