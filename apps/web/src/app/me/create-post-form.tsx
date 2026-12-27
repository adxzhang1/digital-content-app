"use client";

import { useQueryClient } from "@tanstack/react-query";
import { Crown, Globe, UsersRound } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  createPost, createPostUpload, PostRejectedError, uploadFile,
} from "@/features/create-post/create-post-api";
import { draftsKey, saveDraft, type Draft } from "@/features/create-post/drafts";
import { mediaError, uploadInBatches } from "@/features/create-post/media";
import { audiences, canPublish, type PublishAudience } from "@/features/create-post/studio";
import { Modal } from "../modal";
import { MediaPicker } from "./media-picker";
import { PendingView, storePending, type PendingPost } from "./pending-post";
import styles from "./create-post.module.css";

export { readPending } from "./pending-post";

type Props = {
  profileId: string;
  username: string;
  open: boolean;
  pending: PendingPost | null;
  setPending: (pending: PendingPost | null) => void;
  onOpen: () => void;
  onClose: () => void;
  onSaved: () => void;
  onPublished: () => void;
  draft?: Draft;
  paymentsReady: boolean;
  emailVerified: boolean;
};

export function CreatePostForm(props: Props) {
  if (props.pending) return <PendingView {...props} pending={props.pending} />;
  if (!props.open) return null;
  return <Editor {...props} />;
}

type Phase = "editing" | "saving" | "preparing" | "uploading" | "publishing";

function Editor({
  profileId, username, draft, onSaved, setPending, onClose, paymentsReady, emailVerified,
}: Props) {
  const client = useQueryClient();
  const [files, setFiles] = useState<File[]>(draft?.files ?? []);
  const [caption, setCaption] = useState(draft?.caption ?? "");
  const [visibility, setVisibility] = useState<PublishAudience>(draft?.visibility ?? "FOLLOWERS");
  const [phase, setPhase] = useState<Phase>("editing");
  const [error, setError] = useState("");
  const [videoTooLong, setVideoTooLong] = useState(false);
  const [progress, setProgress] = useState(0);
  const upload = useRef<AbortController | null>(null);
  const busy = phase !== "editing";
  const dirty = draft
    ? draft.caption !== caption || draft.files !== files || draft.visibility !== visibility
    : Boolean(files.length || caption);
  const allowed = emailVerified && canPublish(visibility, paymentsReady);

  useEffect(() => () => upload.current?.abort(), []);

  useEffect(() => {
    if (!dirty && !busy) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, busy]);

  function close() {
    if (busy) {
      setError(
        phase === "publishing" || phase === "saving"
          ? "Please wait while we save."
          : "Cancel the upload before closing.",
      );
      return;
    }
    if (!dirty || window.confirm("Discard your unsaved changes?")) onClose();
  }

  async function save() {
    if (busy || !dirty) return;
    setPhase("saving");
    setError("");
    try {
      await saveDraft({ profileId, id: draft?.id, visibility, caption, files });
      await client.invalidateQueries({ queryKey: draftsKey(profileId) });
      onSaved();
    } catch {
      setError("Couldn’t save on this device. Check available storage or allow site data.");
      setPhase("editing");
    }
  }

  async function publish(event: FormEvent) {
    event.preventDefault();
    if (busy || upload.current || !allowed || videoTooLong) return;
    const invalid = mediaError(files);
    if (invalid) return setError(invalid);
    const controller = new AbortController();
    upload.current = controller;
    const { signal } = controller;
    setError("");
    setProgress(0);
    setPhase("preparing");
    try {
      const prepared = await createPostUpload({ files, profileId, signal });
      signal.throwIfAborted();
      setPhase("uploading");
      const loaded = files.map(() => 0);
      const bytes = files.reduce((sum, file) => sum + file.size, 0);
      await uploadInBatches(files, signal, (file, index) =>
        uploadFile(file, prepared.media[index].upload, signal, (value) => {
          loaded[index] = value;
          setProgress(Math.round((100 * loaded.reduce((a, b) => a + b, 0)) / bytes));
        }),
      );
      signal.throwIfAborted();
      setPhase("publishing");
      const pending = { postId: prepared.postId, draftId: draft?.id };
      storePending(profileId, pending);
      try {
        await createPost({ ...prepared, profileId, caption: caption.trim(), visibility });
      } catch (error) {
        // An interrupted request may already have committed. Poll the exact
        // post ID before allowing a second upload unless rejection is certain.
        if (error instanceof PostRejectedError) {
          storePending(profileId, null);
          throw error;
        }
      }
      setPending(pending);
    } catch (err) {
      setError(signal.aborted
        ? "Upload canceled. Your draft is still here."
        : err instanceof Error && !(err instanceof TypeError)
          ? err.message
          : "Upload failed. Check your connection and retry.");
      controller.abort();
      setPhase("editing");
    } finally {
      upload.current = null;
    }
  }

  return (
    <Modal title={draft ? "Edit draft" : "New post"} onClose={close}>
      <div className={styles.composer}>
        <form onSubmit={publish}>
          <fieldset disabled={busy}>
            <MediaPicker
              files={files}
              onFiles={(next) => {
                setVideoTooLong(false);
                setFiles(next);
              }}
              disabled={busy}
              onError={setError}
              onVideoTooLong={setVideoTooLong}
            />
            <label>
              Caption <small>{caption.length} / 2,200</small>
              <textarea
                rows={3}
                placeholder="Write a caption…"
                maxLength={2200}
                value={caption}
                onChange={(event) => setCaption(event.target.value)}
              />
            </label>
            <div>
              <strong id="audience-label">Who can see this?</strong>
              <div role="group" aria-labelledby="audience-label" className={styles.audience}>
                {([
                  ["PUBLIC", Globe], ["FOLLOWERS", UsersRound], ["MEMBERS", Crown],
                ] as const).map(([value, Icon]) => (
                  <button
                    type="button"
                    key={value}
                    disabled={!canPublish(value, paymentsReady)}
                    aria-pressed={visibility === value}
                    onClick={() => setVisibility(value)}
                  >
                    <Icon size={18} /> {audiences[value]}
                  </button>
                ))}
              </div>
              <p>
                {visibility === "PUBLIC"
                  ? "Anyone can view this post, even without an account."
                  : visibility === "FOLLOWERS"
                    ? "Anyone can follow you for free to see this post."
                    : "Only paying members can see this post."}
                {" "}You can’t change the audience after publishing.
              </p>
              {!paymentsReady && <p>Members-only posts require an active payout account.</p>}
            </div>
          </fieldset>
          {videoTooLong && <p role="alert">Choose a video up to 3 minutes long.</p>}
          {!emailVerified && <p role="status">Save your draft, then verify your email in Creator Studio before publishing.</p>}
          {error && <p role="alert">{error}</p>}
          {busy ? (
            <div role="status">
              {phase === "preparing" ? "Preparing upload…"
                : phase === "uploading" ? "Uploading " + progress + "%"
                  : phase === "saving" ? "Saving draft…" : "Saving post…"}
              <progress max={100} value={phase === "uploading" ? progress : undefined}
                aria-label="Upload progress" />
            </div>
          ) : (
            <p>Posting as <strong>@{username}</strong>. Drafts stay on this device, even after you sign out.</p>
          )}
          <footer>
            {!busy && (
              <button type="button" disabled={!dirty || !(caption.trim() || files.length)} onClick={save}>
                Save draft
              </button>
            )}
            {(phase === "preparing" || phase === "uploading") && (
              <button type="button" onClick={() => upload.current?.abort()}>Cancel upload</button>
            )}
            <button className={styles.primary} type="submit"
              disabled={busy || !files.length || videoTooLong || !allowed}>
              {busy && phase !== "saving" ? "Publishing…" : "Publish"}
            </button>
          </footer>
        </form>
      </div>
    </Modal>
  );
}
