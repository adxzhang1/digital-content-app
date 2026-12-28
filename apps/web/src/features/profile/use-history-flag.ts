"use client";

import { useState } from "react";

// A hard permalink can evict the previous page from the browser's Back cache.
// Keep just its display choice, never a viewer, post, thumbnail or query result.
export function useHistoryFlag(name: "orbitSavedList" | "orbitMembersOnly") {
  const [enabled, setEnabled] = useState(() =>
    typeof window !== "undefined" && window.history.state?.[name] === true,
  );
  function change(next: boolean) {
    setEnabled(next);
    try {
      history.replaceState({ ...history.state, [name]: next }, "");
    } catch {
      // Browser history writes can be rate-limited. The live control still works.
    }
  }
  return [enabled, change] as const;
}
