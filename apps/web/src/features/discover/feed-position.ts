import type { QueryClient } from "@tanstack/react-query";

// A browser history entry can outlive the signed-in session. Only a random
// handle goes there. Session changes and cache expiry discard the post ID.
export function restoredPost(client: QueryClient, scope: string) {
  const entry = typeof window !== "undefined" && window.history.state?.orbitFeedEntry;
  return typeof entry === "string" ? client.getQueryData<string>(["feed-position", scope, entry]) : undefined;
}

export function savePosition(client: QueryClient, scope: string, postId: string) {
  const { history } = window;
  let entry = history.state?.orbitFeedEntry;
  if (typeof entry !== "string") {
    // Stamp once, never on every swipe. Keep the router's state and URL.
    try {
      entry = crypto.randomUUID();
      history.replaceState({ ...history.state, orbitFeedEntry: entry }, "");
    } catch {
      // Browsers can rate-limit history writes. Reading must still work.
      return;
    }
  }
  client.setQueryData(["feed-position", scope, entry], postId);
}
