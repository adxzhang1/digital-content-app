import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/features/auth/auth-provider";
import { insightsKey } from "@/features/create-post/create-post-api";
import { profileQueryKey } from "@/features/profile/profile-api";
import { postDetailQueryKey, profilePostsQueryKey, revokePostAccess } from "@/features/profile/post-cache";

export function useRefreshStudioPost() {
  const client = useQueryClient();
  const { account } = useAuth();
  return (username: string, { postId, profileId }: { postId: string; profileId: string }, action: "removed" | "edited") => {
    if (account?.profileId !== profileId) return;
    if (action === "removed") {
      // An interrupted deletion can leave a visible post in the library.
      // A confirmed retry must remove it even if the next refresh fails.
      revokePostAccess(client, username, account.userId, { kind: "deleted", postId });
      client.removeQueries({ queryKey: postDetailQueryKey(username, postId), type: "inactive" });
      client.removeQueries({ queryKey: insightsKey(profileId), type: "inactive" });
    }
    for (const queryKey of [
      ["feed"], ["social"], insightsKey(profileId), profileQueryKey(username),
      profilePostsQueryKey(username), postDetailQueryKey(username, postId),
    ]) void client.invalidateQueries({ queryKey });
  };
}
