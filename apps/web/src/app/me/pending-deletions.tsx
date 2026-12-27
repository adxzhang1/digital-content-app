import { useSyncExternalStore } from "react";
import { useMutation } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import Link from "next/link";
import { deletePost } from "@/features/profile/profile-post-api";
import { deletionSnapshot, pendingIds, watchDeletions } from "@/features/profile/pending-media-deletions";
import styles from "./page.module.css";

type Owner = { profileId: string; username: string };

export function PendingDeletions(owner: Owner) {
  const snapshot = useSyncExternalStore(watchDeletions, () => deletionSnapshot(owner.profileId), () => "");
  const ids = pendingIds(snapshot);
  return ids.map(postId => <RetryDeletion key={postId} {...owner} postId={postId} />);
}

function RetryDeletion({ username, profileId, postId }: Owner & { postId: string }) {
  const post = { postId, profileId };
  const retry = useMutation({
    mutationFn: () => deletePost({ username, post, deleteMode: "force" }),
    retry: false,
    networkMode: "always",
  });
  return (
    <section className={styles.verify} aria-label="Incomplete media deletion">
      <h2><Trash2 size={17} aria-hidden /> Finish deleting media</h2>
      <p role="status">
        Your post is hidden, but some media files may still be stored. Retry deletion or give support this reference.
        {" "}<code>{postId}</code>
      </p>
      <div className={styles.actions}>
        <button type="button" className={styles.destructive} disabled={retry.isPending} onClick={() => {
          if (window.confirm("Permanently delete the remaining media for this post? This cannot be undone.")) {
            retry.mutate();
          }
        }}>
          {retry.isPending ? "Deleting…" : "Retry permanent deletion"}
        </button>
        <Link className={styles.button} href="/help/?category=SAFETY">Contact support</Link>
      </div>
      {(retry.isError || retry.data?.incomplete) && (
        <p className={styles.error} role="alert">Deletion is still unconfirmed. Wait a minute before trying again.</p>
      )}
    </section>
  );
}
