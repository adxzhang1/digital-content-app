import { useSyncExternalStore } from "react";
import { useMutation } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import Link from "next/link";
import { deletePost, MissingDeletionReceipt } from "@/features/profile/profile-post-api";
import {
  deletionSnapshot, pendingDeletions, recordMediaDeletion, watchDeletions,
} from "@/features/profile/pending-media-deletions";
import { useRefreshStudioPost } from "./use-refresh-studio-post";
import styles from "./page.module.css";

type Owner = { profileId: string; username: string };

export function PendingDeletions(owner: Owner) {
  const snapshot = useSyncExternalStore(watchDeletions, () => deletionSnapshot(owner.profileId), () => "");
  return [...pendingDeletions(snapshot)].map(([postId, state]) => (
    <RetryDeletion key={postId} {...owner} postId={postId} withdrawn={state === "incomplete"} />
  ));
}

function RetryDeletion({ username, profileId, postId, withdrawn }: Owner & { postId: string; withdrawn: boolean }) {
  const post = { postId, profileId };
  const refreshPost = useRefreshStudioPost();
  const retry = useMutation({
    mutationFn: () => deletePost({ username, post, deleteMode: "force" }),
    onSuccess: () => refreshPost(username, post, "removed"),
    retry: false,
    networkMode: "always",
  });
  const question = withdrawn
    ? "Permanently delete the remaining media for this post?"
    : "Permanently delete this post and its media if still present?";
  return (
    <section className={styles.verify} aria-label={withdrawn ? "Incomplete media deletion" : "Unconfirmed permanent deletion"}>
      <h2><Trash2 size={17} aria-hidden /> {withdrawn ? "Finish deleting media" : "Deletion unconfirmed"}</h2>
      <p role="status">
        {withdrawn
          ? "Your post is hidden, but some media files may still be stored."
          : "We don’t know if your post was removed. Retrying permanently deletes the post and any remaining files."}
        {" "}Post reference <code>{postId}</code>
      </p>
      <div className={styles.actions}>
        <button type="button" className={styles.destructive} disabled={retry.isPending} onClick={() => {
          if (window.confirm(question + " This cannot be undone.\n\nPost reference " + postId)) {
            retry.mutate();
          }
        }}>
          {retry.isPending ? "Deleting…" : "Retry permanent deletion"}
        </button>
        <Link className={styles.button} href="/help/?category=SAFETY">Contact support</Link>
        <button type="button" className={styles.button} disabled={retry.isPending} onClick={() => {
          if (window.confirm("Dismiss this reminder in this browser? This won’t delete files, cancel a request or confirm deletion. Save the post reference if you need support.")) {
            recordMediaDeletion(profileId, postId, "clear");
          }
        }}>Dismiss reminder</button>
      </div>
      {(retry.isError || retry.data?.incomplete) && (
        <p className={styles.error} role="alert">
          {retry.error instanceof MissingDeletionReceipt
            ? retry.error.message
            : "Media deletion is still unconfirmed. Wait a minute before trying again."}
        </p>
      )}
    </section>
  );
}
