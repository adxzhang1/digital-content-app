import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { audiences } from "@/features/create-post/studio";
import { insightsKey, updateCaption } from "@/features/create-post/create-post-api";
import { profileQueryKey } from "@/features/profile/profile-api";
import { deletePost, postDetailQueryKey, profilePostsQueryKey } from "@/features/profile/profile-post-api";
import type { ProfilePostSummary } from "@/features/profile/profile-data";
import { CopyLink } from "../copy-link";
import { Modal } from "../modal";
import styles from "./page.module.css";

type Props = { username: string; post: ProfilePostSummary; onClose: () => void };

export function ManagePost({ username, post, onClose }: Props) {
  const client = useQueryClient();
  const [caption, setCaption] = useState(post.caption);
  const [confirming, setConfirming] = useState(false);
  const [eraseMedia, setEraseMedia] = useState(false);
  const dirty = caption.trim() !== post.caption;
  const mutation = useMutation({
    mutationFn: async (remove: boolean) => {
      if (remove) return deletePost({ username, post, deleteMode: eraseMedia ? "force" : "soft" });
      return updateCaption(username, post.postId, caption.trim());
    },
    onSuccess: () => {
      for (const queryKey of [
        ["feed"], ["social"], insightsKey(post.profileId), profileQueryKey(username),
        profilePostsQueryKey(username), postDetailQueryKey(username, post.postId),
      ]) void client.invalidateQueries({ queryKey });
      onClose();
    },
  });
  const busy = mutation.isPending;
  function close() {
    if (busy) return;
    if (!dirty || window.confirm("Discard your caption changes?")) onClose();
  }

  return (
    <Modal title={confirming ? "Delete post?" : "Manage post"} onClose={close}>
      {confirming ? (
        <div className={styles.form}>
          <p>This removes the post from your profile and feeds. You can’t restore it from Studio.</p>
          <label className={styles.erase}>
            <input type="checkbox" checked={eraseMedia} disabled={busy}
              onChange={event => setEraseMedia(event.target.checked)} />
            Also delete the media files permanently
          </label>
          <p className={styles.hint}>
            {eraseMedia
              ? "Cached previews or previously downloaded copies may remain."
              : "Orbit will keep the media files in storage."}
          </p>
          <div className={styles.actions}>
            <button className={styles.button} disabled={busy} onClick={() => {
              mutation.reset();
              setEraseMedia(false);
              setConfirming(false);
            }}>Cancel</button>
            <button className={styles.destructive} disabled={busy} onClick={() => mutation.mutate(true)}>
              {busy ? "Deleting…" : eraseMedia ? "Delete permanently" : "Delete post"}
            </button>
          </div>
        </div>
      ) : (
        <form className={styles.form} onSubmit={event => {
          event.preventDefault();
          if (dirty && !busy) mutation.mutate(false);
        }}>
          <p className={styles.hint}>{audiences[post.visibility ?? "SIGNED_IN"]} · {new Date(post.createdAt).toLocaleDateString()}</p>
          <label>
            Caption
            <textarea rows={5} maxLength={2200} disabled={busy} value={caption}
              onChange={event => setCaption(event.target.value)} />
            <small>{caption.length} / 2,200</small>
          </label>
          <div className={styles.actions}>
            <button className={styles.primary} type="submit" disabled={!dirty || busy}>
              {busy ? "Saving…" : "Save changes"}
            </button>
            <CopyLink className={styles.button} label="Copy link" path={`/profiles/${username}/posts/${post.postId}/`} />
            <button type="button" className={styles.remove} disabled={busy} onClick={() => {
              mutation.reset();
              setConfirming(true);
            }}><Trash2 size={16} /> Delete</button>
          </div>
        </form>
      )}
      {mutation.isError && (
        <p className={styles.error} role="alert">
          {mutation.error instanceof TypeError ? "Check your connection and try again." : mutation.error.message}
          {confirming && eraseMedia && " Some files may already be gone. Retry to finish deleting the post."}
        </p>
      )}
    </Modal>
  );
}
