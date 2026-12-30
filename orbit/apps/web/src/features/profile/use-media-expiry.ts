"use client";

import { useCallback, useSyncExternalStore } from "react";

// Renewal is owned by the active detail query. Expiry only removes stale
// material, even when a request hangs or the page wakes after its deadline.
export function useNextMediaExpiry(expiresAt: number, previews?: readonly number[]) {
  // The visible preview window can have earlier deadlines than a renewed
  // active post. Wake at the nearest one with a single timer for the viewer.
  const next = useCallback(() => {
    const now = Date.now();
    let deadline = expiresAt > now ? expiresAt : Infinity;
    for (const time of previews ?? []) {
      if (time > now && time < deadline) deadline = time;
    }
    return deadline;
  }, [expiresAt, previews]);
  const subscribe = useCallback((notify: () => void) => {
    let timer: number;
    function schedule() {
      clearTimeout(timer);
      const deadline = next();
      if (Number.isFinite(deadline)) timer = window.setTimeout(check, Math.min(deadline - Date.now(), 2_147_483_647));
    }
    function check() {
      notify();
      schedule();
    }
    if (!Number.isFinite(next())) return () => {};
    schedule();
    window.addEventListener("pageshow", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pageshow", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [next]);
  return useSyncExternalStore(subscribe, next, () => Infinity);
}

export function useMediaExpiry(expiresAt: number, previews?: readonly number[]) {
  const nearest = useNextMediaExpiry(expiresAt, previews);
  // An unexpired active deadline is always a candidate for the minimum.
  return expiresAt < nearest;
}
