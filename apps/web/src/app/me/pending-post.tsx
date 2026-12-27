import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, CircleCheck, Clock, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { getPostStatus, insightsKey, MissingPostError } from "@/features/create-post/create-post-api";
import { draftsKey, removeDraft } from "@/features/create-post/drafts";
import { profileQueryKey } from "@/features/profile/profile-api";
import { profilePostsQueryKey } from "@/features/profile/profile-post-api";
import { Modal } from "../modal";
import styles from "./create-post.module.css";

export type PendingPost = { postId: string; draftId?: string };

export function readPending(profileId: string): PendingPost | null {
  try {
    const value = sessionStorage.getItem("pending-post:" + profileId);
    if (!value) return null;
    if (/^post_[a-zA-Z0-9_-]+$/.test(value)) return { postId: value };
    const pending = JSON.parse(value);
    if (typeof pending?.postId === "string" && /^post_[a-zA-Z0-9_-]+$/.test(pending.postId)) {
      return pending;
    }
  } catch {
    // Storage can be disabled.
  }
  return null;
}

export function storePending(profileId: string, pending: PendingPost | null) {
  try {
    const key = "pending-post:" + profileId;
    if (pending) sessionStorage.setItem(key, JSON.stringify(pending));
    else sessionStorage.removeItem(key);
  } catch {
    // Tracking still works until the tab is reloaded.
  }
}

type Props = {
  profileId: string;
  username: string;
  pending: PendingPost;
  setPending: (pending: PendingPost | null) => void;
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  onPublished: () => void;
};

const maxChecks = 60;

export function PendingView({
  profileId, username, pending, setPending, open, onOpen, onClose, onPublished,
}: Props) {
  const { postId, draftId } = pending;
  const client = useQueryClient();
  const [cleanupError, setCleanupError] = useState(false);
  const queryKey = ["processing", profileId, postId];
  const status = useQuery({
    queryKey,
    queryFn: ({ signal }) => getPostStatus(postId, signal),
    staleTime: 0,
    retry: 2,
    refetchInterval: ({ state }) =>
      (state.data?.status === "PROCESSING" || state.data?.status === "UPLOADING")
      && !state.error && state.dataUpdateCount < maxChecks
        ? Math.min(15_000, 2_000 + state.dataUpdateCount * 500)
        : false,
  });
  const ready = status.data?.status === "READY";
  const hidden = status.data?.status === "HIDDEN";
  const failed = hidden || status.data?.status === "FAILED" ||
    status.data?.status === "DELETED" || status.error instanceof MissingPostError;
  const stalled = status.isError || (client.getQueryState(queryKey)?.dataUpdateCount ?? 0) >= maxChecks;

  useEffect(() => {
    if (!ready) return;
    storePending(profileId, null);
    void client.invalidateQueries({ queryKey: profileQueryKey(username) });
    void client.invalidateQueries({ queryKey: profilePostsQueryKey(username) });
    void client.invalidateQueries({ queryKey: ["feed"] });
    void client.invalidateQueries({ queryKey: insightsKey(profileId) });
    if (draftId) {
      void removeDraft(profileId, draftId)
        .then(() => client.invalidateQueries({ queryKey: draftsKey(profileId) }))
        .catch(() => setCleanupError(true));
    }
  }, [ready, client, username, profileId, draftId]);

  function dismiss() {
    if (!ready && !failed) {
      onClose();
      return;
    }
    storePending(profileId, null);
    setPending(null);
    if (ready) onPublished();
    else onClose();
  }

  const message = ready ? "Your post is live."
    : hidden ? "This post was hidden by moderation."
    : failed ? "This post couldn’t be published."
      : stalled ? "Check your post status." : "Processing your post…";
  const Icon = ready ? CircleCheck : failed ? TriangleAlert : Clock;

  if (!open) {
    return (
      <button className={styles.notice} onClick={onOpen}>
        <Icon size={18} /> {message} <ArrowRight size={18} />
      </button>
    );
  }

  return (
    <Modal title="Post status" onClose={dismiss}>
      <div className={styles.composer}>
        <div className={styles.result}>
          <Icon size={32} />
          <strong role="status">{message}</strong>
          {cleanupError && <p role="alert">The draft is still saved on this device. Delete it from Drafts.</p>}
          {ready && (
            <a className={styles.primary} href={`/profiles/${username}/posts/${postId}/`}>View post</a>
          )}
          {failed && !hidden && (
            <p>Check your media format, file size and video length before trying again.
              {draftId && " Your saved draft is still available."}
            </p>
          )}
          {!ready && !failed && (
            <>
              <p>{stalled ? "Processing can take a few minutes. You can check again here."
                : "You can close this window. We’ll keep checking while Studio is open."}</p>
              {stalled && (
                <button disabled={status.isFetching} onClick={() => void status.refetch()}>
                  Check again
                </button>
              )}
              <button onClick={() => {
                if (window.confirm("Stop tracking this post? It may still publish.")) {
                  storePending(profileId, null);
                  setPending(null);
                  onClose();
                }
              }}>Stop tracking</button>
            </>
          )}
          <button onClick={dismiss}>{ready ? "Back to posts" : "Close"}</button>
        </div>
      </div>
    </Modal>
  );
}
