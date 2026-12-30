import type { QueryClient } from "@tanstack/react-query";
import { firebaseAuth } from "@/lib/firebase";
import { denyViewerPosts, PostAccessDenied } from "./post-cache";

// POST_LOCKED carries an ordinary, redacted post and is handled first by
// the detail endpoint. Only a session denial should clear other posts.
export function checkPostAccess(response: Response) {
  if (response.status === 401 || response.status === 403) throw new PostAccessDenied();
}

export async function withPostAccess<T>(
  client: QueryClient, userId: string | undefined, signal: AbortSignal | undefined, load: () => Promise<T>,
) {
  const user = firebaseAuth.currentUser;
  try {
    return await load();
  } catch (error) {
    if (error instanceof PostAccessDenied && user && userId &&
        !signal?.aborted && firebaseAuth.currentUser === user) {
      denyViewerPosts(client, userId, error);
    }
    throw error;
  }
}
