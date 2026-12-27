import { assertCurrentAccount, getCurrentIdToken } from "@/lib/auth-client";
import { publicConfig } from "@/lib/config";
import type { Creator } from "@/features/discover/catalog";

export const themes = ["ember", "lunar", "ocean", "citrus"] as const;
export type Theme = typeof themes[number];
export type Orbit = {
  orbitId: string;
  title: string;
  theme: Theme;
  profileIds: string[];
  revision?: string;
  updatedAt?: string;
};
export type Shelf = { orbits: Orbit[]; profiles: Creator[] };

export const starters: Orbit[] = [
  { orbitId: "sunset", title: "Golden hour", theme: "ember", profileIds: ["orbit-miareyes", "orbit-sofiarossi", "orbit-kaiellis"] },
  { orbitId: "night", title: "After hours", theme: "lunar", profileIds: ["orbit-mileswest", "orbit-renaoki", "orbit-niajames"] },
  { orbitId: "coast", title: "Beyond the city", theme: "ocean", profileIds: ["orbit-lucahill", "orbit-kaiellis", "orbit-sofiarossi"] },
];

export function openOrbit(id: string) {
  return "/?orbit=" + encodeURIComponent(id);
}

const guestKey = "orbit:guest:orbits:v1";
const conflict = "This orbit changed elsewhere. Reopen it to see the latest version.";

// Guests can mix the built-in galleries on this device. Account feeds
// always come from authenticated storage and never read the guest key.
function readGuest(): Shelf {
  const empty = { orbits: [], profiles: [] };
  const value = window.localStorage.getItem(guestKey);
  if (!value) return empty;
  const models: unknown = JSON.parse(value);
  if (!Array.isArray(models)) return empty;
  const orbits = models.slice(0, 8).filter(item => item && typeof item.title === "string" &&
    /^[1-8]$/.test(item.orbitId) && themes.includes(item.theme) &&
    Array.isArray(item.profileIds) && item.profileIds.length <= 8 &&
    item.profileIds.every((id: unknown) => typeof id === "string" && id.startsWith("orbit-")));
  return { orbits, profiles: [] };
}

async function request<T>(uid: string, path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(publicConfig.apiBaseUrl + "/me/orbits" + path, {
    ...options,
    cache: "no-store",
    headers: {
      authorization: "Bearer " + await getCurrentIdToken(false, uid),
      ...(options.body && { "content-type": "application/json" }),
    },
    signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
  });
  if (response.status === 409) throw new Error(conflict);
  if (!response.ok) throw new Error("Couldn’t update your orbits. Try again.");
  const value = await response.json();
  assertCurrentAccount(uid);
  return value;
}

export function fetchShelf(uid: string | null, signal: AbortSignal) {
  return uid === null ? Promise.resolve(readGuest()) : request<Shelf>(uid, "", { signal });
}

export type Change = { orbit: Orbit; remove?: boolean };
export async function editOrbit(uid: string | null, { orbit, remove }: Change) {
  const { orbitId, title, theme, profileIds, revision } = orbit;
  if (uid !== null) {
    if (remove) await request(uid, "/" + orbitId + "?revision=" + encodeURIComponent(revision ?? ""), { method: "DELETE" });
    else await request(uid, "/" + orbitId, {
      method: "PUT",
      body: JSON.stringify({ title, theme, profileIds, revision }),
    });
    return;
  }
  const { orbits } = readGuest();
  if (orbits.find(item => item.orbitId === orbitId)?.revision !== revision) throw new Error(conflict);
  const updated = orbits.filter(item => item.orbitId !== orbitId);
  if (!remove) updated.push({ orbitId, title, theme, profileIds, revision: crypto.randomUUID(), updatedAt: new Date().toISOString() });
  window.localStorage.setItem(guestKey, JSON.stringify(updated));
}
