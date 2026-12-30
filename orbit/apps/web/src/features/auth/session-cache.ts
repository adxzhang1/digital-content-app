import type { QueryClient } from "@tanstack/react-query";

// Keep public reads mounted while Firebase resolves. Treat every new cache
// family as private by default, including Studio drafts, uploads and reports.
// Device drafts live separately in IndexedDB and still belong to their creator.
export function clearSessionCache(client: QueryClient) {
  client.removeQueries({
    predicate: ({ queryKey: [root], state: { data } }) => {
      if (root === "creator-search") return false;
      // An owner's profile update can include the private account ID.
      if (root === "profile") return !!data && typeof data === "object" && "userId" in data;
      return true;
    },
  });
  // Completed writes can retain variables such as comments and captions.
  client.getMutationCache().clear();
}
