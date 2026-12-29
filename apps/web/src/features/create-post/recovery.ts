import type { Publication } from "./create-post-api";

export type PendingPost = {
  postId: string;
  draftId?: string;
  recovery?: boolean;
  retry?: Publication;
  retryAt?: number;
};

const key = (profileId: string) => "pending-post:" + profileId;
const postIdPattern = /^post_[a-zA-Z0-9_-]+$/;

export function readPending(profileId: string): PendingPost | null {
  try {
    const value = window.sessionStorage.getItem(key(profileId));
    if (!value) return null;
    // Older Studio sessions tracked just the post ID.
    if (postIdPattern.test(value)) return { postId: value };
    const { postId, draftId, recovery, retryAt } = JSON.parse(value);
    if (typeof postId !== "string" || !postIdPattern.test(postId)) return null;
    if (recovery !== true || typeof draftId !== "string" || !draftId) return { postId };
    return { postId, draftId, recovery, retryAt: Number.isFinite(retryAt) ? retryAt : undefined };
  } catch {
    // Invalid data or blocked storage must not prevent Studio from opening.
    return null;
  }
}

export function storePending(profileId: string, pending: PendingPost | null) {
  try {
    // Never serialize the retry request, its caption or media details.
    // Creators who opt out of recovery keep it only in the current editor.
    if (pending?.recovery) {
      const { postId, draftId, retryAt } = pending;
      window.sessionStorage.setItem(key(profileId), JSON.stringify({ postId, draftId, recovery: true, retryAt }));
    } else {
      window.sessionStorage.removeItem(key(profileId));
    }
  } catch {
    // Tracking still works until the tab is reloaded.
  }
}
