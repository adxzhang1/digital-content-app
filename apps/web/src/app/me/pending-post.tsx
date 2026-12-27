import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, CircleCheck, Clock, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { createPost, getPostStatus, insightsKey, MissingPostError, type Publication } from "@/features/create-post/create-post-api";
import { draftsKey, loadDraft, removeDraft, setSubmission } from "@/features/create-post/drafts";
import { profileQueryKey } from "@/features/profile/profile-api";
import { profilePostsQueryKey } from "@/features/profile/profile-post-api";
import { Modal } from "../modal";
import styles from "./create-post.module.css";

export type PendingPost = { postId: string; draftId?: string; recovery?: boolean; retry?: Publication };

export function readPending(profileId: string): PendingPost | null {
  try {
    const value = sessionStorage.getItem("pending-post:" + profileId);
    if (!value) return null;
    if (/^post_[a-zA-Z0-9_-]+$/.test(value)) return { postId: value };
    const pending = JSON.parse(value);
    if (typeof pending?.postId === "string" && /^post_[a-zA-Z0-9_-]+$/.test(pending.postId)) {
      return { postId: pending.postId, draftId: pending.draftId, recovery: pending.recovery };
    }
  } catch {
    // Storage can be disabled.
  }
  return null;
}

export function storePending(profileId: string, pending: PendingPost | null) {
  try {
    const key = "pending-post:" + profileId;
    // The opt-out path is memory-only. Never serialize a caption, preview,
    // or upload metadata into session storage, even on a shared device.
    if (pending?.recovery) {
      sessionStorage.setItem(key, JSON.stringify({ postId: pending.postId, draftId: pending.draftId, recovery: true }));
    } else sessionStorage.removeItem(key);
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
  onSaved: () => void;
};

const maxChecks = 60;

export function PendingView({
  profileId, username, pending, setPending, open, onOpen, onClose, onPublished, onSaved,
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
  const uploading = status.data?.status === "UPLOADING";

  const resume = useMutation({
    networkMode: "always",
    mutationFn: async () => {
      if (!uploading) throw new Error("Check post status again.");
      if (pending.retry) return createPost(pending.retry);
      if (!draftId) throw new Error("No recovery copy found.");
      const draft = await loadDraft(profileId, draftId);
      if (draft.submission?.postId !== postId) throw new Error("No recovery copy found.");
      // Use the same one-use reservation. Retrying must never create a new
      // post, request another upload grant or broaden the original audience.
      await createPost({
        ...draft.submission, profileId, caption: draft.caption.trim(), visibility: draft.visibility,
        publicPreview: draft.publicPreview,
      });
    },
    onSettled: () => status.refetch(),
  });

  useEffect(() => {
    if (!ready) return;
    storePending(profileId, null);
    void client.invalidateQueries({ queryKey: profileQueryKey(username) });
    void client.invalidateQueries({ queryKey: profilePostsQueryKey(username) });
    void client.invalidateQueries({ queryKey: ["feed"] });
    void client.invalidateQueries({ queryKey: insightsKey(profileId) });
    if (draftId) {
      void removeDraft(profileId, draftId, postId)
        .then(() => client.invalidateQueries({ queryKey: draftsKey(profileId) }))
        .catch(() => setCleanupError(true));
    }
  }, [ready, client, username, profileId, draftId, postId]);

  const finish = useMutation({
    networkMode: "always",
    mutationFn: async () => {
      if (!ready && draftId && pending.recovery) {
        await setSubmission(profileId, draftId, { clear: postId });
        await client.invalidateQueries({ queryKey: draftsKey(profileId) });
      }
    },
    onSettled: () => {
      storePending(profileId, null);
      setPending(null);
      if (ready) onPublished();
      else if (draftId) onSaved();
      else onClose();
    },
  });
  const busy = resume.isPending || finish.isPending;

  function dismiss() {
    if (busy) return;
    if (ready || failed) finish.mutate();
    else onClose();
  }

  const message = ready ? "Your post is live."
    : hidden ? "This post was hidden by moderation."
    : failed ? "This post couldn’t be published."
    : uploading ? "Your upload hasn’t been published yet."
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
              {uploading && (pending.recovery || pending.retry) ? (
                <>
                  <p>Finish this post with the files you already uploaded.</p>
                  <button className={styles.primary} disabled={busy} onClick={() => resume.mutate()}>
                    {resume.isPending ? "Publishing…" : "Finish publishing"}
                  </button>
                  {resume.isError && (
                    <p role="alert">
                      {resume.error instanceof TypeError ? "Check your connection and retry." : resume.error.message}
                      {pending.recovery && " If the upload expired, stop tracking and reopen your draft."}
                    </p>
                  )}
                </>
              ) : (
                <p>{stalled ? "Processing can take a few minutes. You can check again here."
                  : "You can close this window. We’ll keep checking while Studio is open."}</p>
              )}
              {stalled && (
                <button disabled={status.isFetching} onClick={() => void status.refetch()}>
                  Check again
                </button>
              )}
              <button disabled={busy} onClick={() => {
                if (window.confirm("Stop tracking this post? It may still publish." +
                  (pending.retry ? " You’ll lose the option to retry this upload." : ""))) {
                  finish.mutate();
                }
              }}>Stop tracking</button>
            </>
          )}
          <button disabled={busy} onClick={dismiss}>
            {ready ? "Back to posts" : failed && draftId ? "Back to drafts" : "Close"}
          </button>
        </div>
      </div>
    </Modal>
  );
}
