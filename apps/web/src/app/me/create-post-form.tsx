"use client";

import { maxVideoSeconds } from "@digital-content/core/media";
import { allowsPublicPreview, captionLimit, type PublishAudience } from "@digital-content/core/posts";
import { useQueryClient } from "@tanstack/react-query";
import { Crown, Globe, LockKeyhole, UsersRound } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { draftsKey, saveDraft, type Draft } from "@/features/create-post/drafts";
import { mediaError } from "@/features/create-post/media";
import { publishPost, uploadPostMedia } from "@/features/create-post/publish";
import type { PendingPost } from "@/features/create-post/recovery";
import { audiences, canPublish, previewFor } from "@/features/create-post/studio";
import { KeyboardGuide } from "@/ui/keyboard-guide";
import { Modal } from "@/ui/modal";
import { MediaPicker, ReviewMedia } from "./media-picker";
import { MembershipHint, useMembershipReadiness } from "./membership-readiness";
import { PublicPreviewField } from "./public-preview";
import { useUnsavedEditor } from "./use-unsaved-editor";
import styles from "./create-post.module.css";

type Props = {
  profileId: string;
  username: string;
  onPending: (pending: PendingPost) => void;
  onClose: () => void;
  onSaved: () => void;
  draft?: Draft;
  emailVerified: boolean;
};

type Phase = "editing" | "saving" | "checking" | "preparing" | "uploading" | "publishing";
const videoDurationError = `Choose a video up to ${maxVideoSeconds / 60} minutes long.`;

export function CreatePostForm({
  profileId, username, draft, onSaved, onPending, onClose, emailVerified,
}: Props) {
  const client = useQueryClient();
  const readiness = useMembershipReadiness();
  const paymentsReady = readiness.status === "ready";
  const [snapshot, setSnapshot] = useState(draft);
  const [recovery, setRecovery] = useState(true);
  const [screen, setScreen] = useState<"edit" | "review" | "leave">("edit");
  const [files, setFiles] = useState<File[]>(draft?.files ?? []);
  const [caption, setCaption] = useState(draft?.caption ?? "");
  const [preview, setPreview] = useState(draft?.publicPreview ?? "");
  const [visibility, setVisibility] = useState<PublishAudience>(draft?.visibility ?? "FOLLOWERS");
  const [phase, setPhase] = useState<Phase>("editing");
  const [error, setError] = useState("");
  const [videoTooLong, setVideoTooLong] = useState(false);
  const [progress, setProgress] = useState(0);
  const upload = useRef<AbortController | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const busy = phase !== "editing";
  const publicPreview = previewFor(visibility, preview);
  const content = { profileId, caption, visibility, publicPreview };
  const dirty = snapshot
    ? snapshot.caption !== caption || snapshot.files !== files || snapshot.visibility !== visibility ||
      snapshot.publicPreview !== publicPreview
    : Boolean(files.length || caption || publicPreview);
  const allowed = emailVerified && canPublish(visibility, paymentsReady);
  const canSave = dirty && Boolean(caption.trim() || files.length || publicPreview);

  useEffect(() => () => upload.current?.abort(), []);

  useEffect(() => {
    const dialog = form.current?.closest("dialog");
    if (!dialog || !navigator.maxTouchPoints) return;
    // Safari can retain the portrait keyboard's page and dialog offsets
    // after rotation. Reset once when the two-column composer takes over.
    const landscape = matchMedia("(min-width: 640px) and (max-height: 520px)");
    const pageTop = window.scrollY;
    let frame = 0;
    function reframe() {
      cancelAnimationFrame(frame);
      if (!landscape.matches) return;
      frame = requestAnimationFrame(() => {
        if (!dialog?.open) return;
        dialog.scrollTop = 0;
        window.scrollTo({ top: pageTop, behavior: "instant" });
      });
    }
    landscape.addEventListener("change", reframe);
    return () => {
      cancelAnimationFrame(frame);
      landscape.removeEventListener("change", reframe);
    };
  }, [screen]);

  useUnsavedEditor(dirty, busy);

  function close() {
    if (busy) {
      setError(
        phase === "publishing" || phase === "saving"
          ? "Please wait while we save."
          : "Cancel the upload before closing.",
      );
      return;
    }
    if (dirty) setScreen("leave");
    else if (snapshot) onSaved();
    else onClose();
  }

  async function persist() {
    if (snapshot && !dirty) return snapshot;
    const saved = await saveDraft({ ...content, id: snapshot?.id, files });
    setSnapshot(saved);
    return saved;
  }

  async function save() {
    if (busy || !canSave) return;
    setPhase("saving");
    setError("");
    try {
      await persist();
      void client.invalidateQueries({ queryKey: draftsKey(profileId) });
      onSaved();
    } catch {
      setScreen("edit");
      setError("Couldn’t save on this device. Check available storage or allow site data.");
      setPhase("editing");
    }
  }

  async function publish() {
    if (busy || upload.current || !allowed || videoTooLong) return;
    const invalid = mediaError(files);
    if (invalid) return setError(invalid);
    if (publicPreview && screen !== "review") {
      setScreen("review");
      return;
    }
    setScreen("edit");
    const controller = new AbortController();
    upload.current = controller;
    const { signal } = controller;
    setError("");
    setPhase("preparing");
    let saved: Draft | undefined;
    try {
      if (recovery) {
        try {
          saved = await persist();
        } catch {
          throw new Error("Can’t save a recovery copy. Free up storage or turn off recovery to publish without one.");
        }
      }
      signal.throwIfAborted();
      if (visibility === "MEMBERS") {
        setPhase("checking");
        if (!await readiness.verify(signal)) {
          setPhase("editing");
          return;
        }
        setPhase("preparing");
      }
      const submission = await uploadPostMedia(profileId, files, signal, percent => {
        setPhase("uploading");
        setProgress(percent);
      });
      setPhase("publishing");
      const pending = await publishPost(submission, {
        ...content, draftId: saved?.id ?? snapshot?.id, recovery: Boolean(saved),
      });
      onPending(pending);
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
      if (saved) void client.invalidateQueries({ queryKey: draftsKey(profileId) });
    }
  }

  if (screen === "review" && publicPreview) {
    return (
      <Modal key="review" title="Review post" onClose={() => setScreen("edit")}>
        <div className={styles.composer}>
          <p className={styles.postingAs}>Posting as <strong>@{username}</strong></p>
          <div className={styles.review}>
            <section aria-label="Public preview">
              <h3><Globe size={16} aria-hidden /> Everyone</h3>
              <blockquote>{publicPreview}</blockquote>
              <p>This preview is public, even for people who aren’t signed in.</p>
            </section>
            <section aria-label="Restricted content">
              <div className={styles.reviewHeading}>
                <h3><LockKeyhole size={16} aria-hidden />
                  {visibility === "MEMBERS" ? "Members only" : "Followers and members"}
                </h3>
                <p>{files[0]?.type.startsWith("video/") ? "1 video" :
                  files.length + (files.length === 1 ? " photo" : " photos")}</p>
              </div>
              <ReviewMedia files={files} onVideoTooLong={setVideoTooLong} />
              {videoTooLong && <p role="alert">{videoDurationError}</p>}
              {caption.trim() && <blockquote>{caption.trim()}</blockquote>}
            </section>
          </div>
          <footer>
            <button type="button" onClick={() => setScreen("edit")}>Edit post</button>
            <button type="button" className={styles.primary} disabled={!allowed || videoTooLong}
              onClick={() => void publish()}>Publish</button>
          </footer>
        </div>
      </Modal>
    );
  }

  if (screen === "leave") {
    return (
      <Modal title="Leave editor?" onClose={() => { if (!busy) setScreen("edit"); }}>
        <div className={styles.composer}>
          <div className={styles.result}>
            <p>Drafts are saved on this device and remain here after you sign out.</p>
            {canSave && <button className={styles.primary} disabled={busy} onClick={save}>
              {busy ? "Saving…" : "Save draft"}
            </button>}
            <button disabled={busy} onClick={() => setScreen("edit")}>Continue editing</button>
            <button className={styles.discard} disabled={busy} onClick={onClose}>Discard changes</button>
          </div>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title={draft ? "Edit draft" : "New post"} onClose={close}>
      <div className={styles.composer}>
        <form ref={form} onSubmit={event => { event.preventDefault(); void publish(); }}>
          <KeyboardGuide />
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
              Caption <small>{caption.length} / {captionLimit.toLocaleString("en-US")}</small>
              <textarea
                rows={3}
                placeholder="Write a caption…"
                maxLength={captionLimit}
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
                    aria-describedby={value === "MEMBERS" && !paymentsReady ? "membership-readiness" : undefined}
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
              <MembershipHint readiness={readiness} selected={visibility === "MEMBERS"} />
              {allowsPublicPreview(visibility) && (
                <PublicPreviewField value={preview} onChange={setPreview} disabled={busy} />
              )}
            </div>
          </fieldset>
          {videoTooLong && <p role="alert">{videoDurationError}</p>}
          {!emailVerified && <p role="status">Save your draft, then verify your email in Creator Studio before publishing.</p>}
          {error && <p role="alert">{error}</p>}
          {busy ? (
            <div role="status">
              {phase === "checking" ? "Checking paid memberships…"
                : phase === "preparing" ? "Preparing upload…"
                : phase === "uploading" ? "Uploading " + progress + "%"
                  : phase === "saving" ? "Saving draft…" : "Saving post…"}
              <progress max={100} value={phase === "uploading" ? progress : undefined}
                aria-label="Upload progress" />
            </div>
          ) : (
            <div>
              <label className={styles.recovery}>
                <input type="checkbox" checked={recovery} onChange={event => setRecovery(event.target.checked)} />
                Save a recovery draft before uploading
              </label>
              <p>Posting as <strong>@{username}</strong>. {recovery
                ? "Drafts stay on this device after sign-out. Studio removes the copy when it confirms your post is live."
                : "Keep Studio open until the post is live. Leaving or reloading can lose your changes."}</p>
            </div>
          )}
          <footer>
            {!busy && (
              <button type="button" disabled={!canSave} onClick={save}>
                {snapshot && !dirty ? "Draft saved" : "Save draft"}
              </button>
            )}
            {(phase === "checking" || phase === "preparing" || phase === "uploading") && (
              <button type="button" onClick={() => upload.current?.abort()}>Cancel upload</button>
            )}
            <button className={styles.primary} type="submit"
              disabled={busy || !files.length || videoTooLong || !allowed}>
              {busy && phase !== "saving" ? "Publishing…" : publicPreview ? "Review post" : "Publish"}
            </button>
          </footer>
        </form>
      </div>
    </Modal>
  );
}
