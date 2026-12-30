import { useState } from "react";
import { useMutation, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { useAuth } from "@/features/auth/auth-provider";
import { allowsPublicPreview, captionLimit } from "@digital-content/core/posts";
import { audiences } from "@/features/create-post/studio";
import { updatePostText } from "@/features/create-post/create-post-api";
import { postsPageKey, type PostsPage } from "@/features/profile/post-cache";
import { deletePost } from "@/features/profile/profile-post-api";
import type { ProfilePostSummary } from "@/features/profile/profile-data";
import { CopyLink } from "@/ui/copy-link";
import { Modal } from "@/ui/modal";
import { KeyboardGuide } from "@/ui/keyboard-guide";
import { PublicPreviewField } from "./public-preview";
import { useRefreshStudioPost } from "./use-refresh-studio-post";
import { useUnsavedEditor } from "./use-unsaved-editor";
import styles from "./page.module.css";

type Props = { username: string; post: ProfilePostSummary; onClose: (confirmation?: string) => void };

export function ManagePost({ username, post, onClose }: Props) {
  const client = useQueryClient();
  const { account } = useAuth();
  const refreshPost = useRefreshStudioPost();
  const [caption, setCaption] = useState(post.caption);
  const [preview, setPreview] = useState(post.publicPreview ?? "");
  const [confirming, setConfirming] = useState(false);
  const [eraseMedia, setEraseMedia] = useState(false);
  const eligible = allowsPublicPreview(post.visibility);
  const captionChanged = caption.trim() !== post.caption;
  const previewChanged = eligible && preview.trim() !== (post.publicPreview ?? "");
  const dirty = captionChanged || previewChanged;
  const mutation = useMutation({
    mutationFn: async (remove: boolean) => {
      if (remove) return deletePost({ username, post, deleteMode: eraseMedia ? "force" : "soft" });
      const saved = await updatePostText(username, post.postId, {
        caption: captionChanged ? caption.trim() : undefined,
        publicPreview: previewChanged ? preview.trim() : undefined,
      });
      if ((captionChanged && saved.caption !== caption.trim()) ||
          (previewChanged && (saved.publicPreview ?? "") !== preview.trim())) {
        throw new Error("Couldn’t confirm those changes. Please try again.");
      }
      return saved;
    },
    onSuccess: (updated, removed) => {
      // A removed preview is absent in the response. Replace it explicitly in
      // the owner's library so a failed refresh can't resurrect the old text.
      if ("caption" in updated && account?.profileId === post.profileId) {
        client.setQueriesData<InfiniteData<PostsPage>>(
          { queryKey: postsPageKey(username, account.userId), exact: true },
          current => current && {
            ...current,
            pages: current.pages.map(page => ({
              ...page,
              posts: page.posts.map(entry => entry.postId === updated.postId && !entry.locked
                ? { ...entry, caption: updated.caption, publicPreview: updated.publicPreview }
                : entry),
            })),
          },
        );
      }
      refreshPost(username, post, removed ? "removed" : "edited");
      if ("incomplete" in updated) {
        // A partial purge already has its own persistent recovery panel.
        if (updated.incomplete) onClose();
        else onClose(eraseMedia ? "Post and media deleted." : "Post removed.");
      } else if (captionChanged && previewChanged) {
        onClose("Post changes saved.");
      } else if (previewChanged) {
        onClose(updated.publicPreview ? "Public preview saved." : "Public preview removed.");
      } else {
        onClose("Caption saved.");
      }
    },
  });
  const busy = mutation.isPending;
  useUnsavedEditor(dirty, busy);
  function close() {
    if (busy) return;
    if (!dirty || window.confirm("Discard your changes to this post?")) onClose();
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
          <KeyboardGuide />
          <p className={styles.hint}>{audiences[post.visibility ?? "SIGNED_IN"]} · {new Date(post.createdAt).toLocaleDateString()}</p>
          <label>
            Caption
            <textarea rows={5} maxLength={captionLimit} disabled={busy} value={caption}
              onChange={event => setCaption(event.target.value)} />
            <small>{caption.length} / {captionLimit.toLocaleString("en-US")}</small>
          </label>
          {eligible && <PublicPreviewField value={preview} onChange={setPreview} disabled={busy} />}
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
          {confirming && eraseMedia && " Some files may already be gone. Check the reminder in Studio."}
        </p>
      )}
    </Modal>
  );
}
