"use client";

import type { FormEvent } from "react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import Image from "next/image";
import { ImagePlus, MapPinOff } from "lucide-react";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/features/auth/auth-provider";
import { firebaseAuth } from "@/lib/firebase";
import { maxPhotoBytes } from "@/features/create-post/media";
import { avatarInitial } from "@/features/profile/avatar-initial";
import {
  createProfilePictureUpload,
  finishProfilePicture,
  profileQueryKey,
  uploadProfilePictureFile,
  type PictureAttempt,
  type Profile,
} from "@/features/profile/profile-api";
import { Modal } from "../../modal";
import { useUnsavedEditor } from "../use-unsaved-editor";
import styles from "../page.module.css";
import photo from "./edit-profile-picture.module.css";

type EditProfilePictureProps = {
  onClose: () => void;
  onUpdated: (profile: Profile) => void;
  username: string;
};

const labels = {
  save: "Save",
  changed: "Replace current photo",
  retry: "Retry processing",
  pending: "Check status",
  failed: "Upload again",
};

export function EditProfilePicture(props: EditProfilePictureProps) {
  const { account, firebaseUser } = useAuth();
  if (!account || !firebaseUser || account.username !== props.username) return null;
  return (
    <PictureEditor key={firebaseUser.uid + ":" + account.profileId}
      {...props} uid={firebaseUser.uid} profileId={account.profileId} />
  );
}

function PictureEditor({
  onClose, onUpdated, username, uid, profileId,
}: EditProfilePictureProps & { uid: string; profileId: string }) {
  const client = useQueryClient();
  // Observe the profile already loaded by Studio, including a late first read.
  const { data: cached } = useQuery<Profile | null>({ queryKey: profileQueryKey(username), queryFn: skipToken });
  const profile = cached?.profileId === profileId ? cached : null;
  const upload = useRef<AbortController | null>(null);
  const [uploaded, setUploaded] = useState<PictureAttempt>();
  const [action, setAction] = useState<keyof typeof labels>("save");
  const [phase, setPhase] = useState<"editing" | "uploading" | "processing">("editing");
  const busy = phase !== "editing";
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreviewUrl, setImagePreviewUrl] = useState("");
  const [imageProgress, setImageProgress] = useState(0);
  const [error, setError] = useState("");
  const imagePreviewUrlRef = useRef("");
  const currentPhoto = profile?.image?.url;
  const preview = imagePreviewUrl || currentPhoto;
  const compare = action === "changed" && !!currentPhoto;
  const showLocationHint = !!imageFile && !busy && action === "save";
  const hint = useId();
  useUnsavedEditor(!!imageFile, busy || !!uploaded, uploaded
    ? "Leave the editor? Processing may continue, and you’ll lose the option to retry this upload."
    : "Leave while uploading? Your photo upload may be interrupted.");

  useLayoutEffect(() => {
    return () => {
      upload.current?.abort();
      upload.current = null;
      if (imagePreviewUrlRef.current) {
        URL.revokeObjectURL(imagePreviewUrlRef.current);
      }
    };
  }, []);

  function handleImageChange(file: File | undefined) {
    if (!file || upload.current) return;
    setUploaded(undefined);
    setAction("save");
    URL.revokeObjectURL(imagePreviewUrlRef.current);
    imagePreviewUrlRef.current = "";

    if (
      !file.size ||
      file.size > maxPhotoBytes ||
      !["image/jpeg", "image/png", "image/webp"].includes(file.type)
    ) {
      setError("Choose a non-empty JPEG, PNG or WebP photo up to 10 MB.");
      setImageFile(null);
      setImagePreviewUrl("");
      return;
    }
    const previewUrl = URL.createObjectURL(file);

    imagePreviewUrlRef.current = previewUrl;
    setImageFile(file);
    setImagePreviewUrl(previewUrl);
    setImageProgress(0);
    setError("");
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!imageFile || upload.current || firebaseAuth.currentUser?.uid !== uid) return;
    const controller = new AbortController();
    upload.current = controller;
    const session = { uid, profileId, signal: controller.signal };
    const current = () => upload.current === controller && firebaseAuth.currentUser?.uid === uid;
    const key = profileQueryKey(username);
    let attempt = uploaded;
    setError("");
    try {
      if (!attempt) {
        setPhase("uploading");
        setImageProgress(0);
        const before = client.getQueryData<Profile>(key);
        const reservation = await createProfilePictureUpload(imageFile, session);
        await uploadProfilePictureFile(imageFile, reservation.upload, session, setImageProgress);
        if (!current()) return;
        attempt = {
          imageId: reservation.imageId,
          previousId: before?.profileId !== profileId ? undefined
            : before.image ? before.image.imageId || undefined : null,
        };
        setUploaded(attempt);
      }
      setPhase("processing");
      const result = await finishProfilePicture(attempt, username, session,
        !uploaded ? "submit" : action === "retry" ? "retry" : "check");
      if (!current()) return;
      if ("profile" in result) {
        await client.cancelQueries({ queryKey: key, exact: true });
        if (!current()) return;
        controller.signal.throwIfAborted();
        if (result.kind === "saved") return onUpdated(result.profile);
        client.setQueryData(key, result.profile);
        void client.invalidateQueries({ queryKey: ["feed"] });
        setUploaded(undefined);
        setAction("changed");
        setError("Your profile picture changed. Keep the current photo or replace it with your selection.");
      } else {
        if (result.kind === "failed") setUploaded(undefined);
        setAction(result.kind);
        setError(result.message);
      }
    } catch (error) {
      if (!current()) return;
      if (attempt) {
        setAction("pending");
        setError(controller.signal.aborted ? "Processing may continue. Check the status again when you’re ready." :
          "Couldn’t confirm the update. Check the status again without uploading another copy.");
      } else {
        setError(controller.signal.aborted ? "Upload canceled." :
          error instanceof Error && !(error instanceof TypeError || error instanceof DOMException)
            ? error.message : "Couldn’t upload this photo. Check your connection and try again.");
      }
    } finally {
      if (current()) {
        upload.current = null;
        setPhase("editing");
      }
    }
  }

  function close() {
    if ((action !== "changed" || busy) && imageFile && !window.confirm(uploaded
      ? "Close the editor? Processing may continue, and you’ll lose the option to retry this upload."
      : "Discard your changes?")) return;
    onClose();
  }

  return (
    <Modal title="Edit profile picture" onClose={close}>
      <form className={styles.form} onSubmit={handleSubmit}>
        <div className={photo.panel} data-compare={compare || undefined}>
          {compare ? (
            <div className={photo.compare}>
              <figure>
                <Image alt="" src={currentPhoto} width={100} height={100} />
                <figcaption>Current photo</figcaption>
              </figure>
              <figure>
                <Image alt="" src={imagePreviewUrl} width={100} height={100} />
                <figcaption>Selected photo</figcaption>
              </figure>
            </div>
          ) : (
            <figure className={photo.selection}>
              <div className={`${styles.profilePicturePreview} ${photo.avatar}`}>
                {preview ? <Image src={preview} width={112} height={112} unoptimized
                  alt={imageFile ? "Selected profile picture" : "Current profile picture"} /> :
                  avatarInitial(profile?.displayName ?? "", username)}
              </div>
              <figcaption aria-live="polite" title={imageFile?.name}>
                {imageFile ? <bdi>{imageFile.name}</bdi> : "@" + username}
              </figcaption>
            </figure>
          )}
          <div className={photo.controls}>
            <label className={photo.picker}>
              <ImagePlus size={18} aria-hidden />
              <span id={hint + "-action"}>{imageFile ? "Choose another photo" : "Choose photo"}</span>
              <input
                disabled={busy}
                accept="image/jpeg,image/png,image/webp"
                aria-label="Profile picture"
                aria-describedby={hint + "-action " + hint}
                onChange={(event) => handleImageChange(event.target.files?.[0])}
                type="file"
              />
            </label>
            <span className={photo.formats} id={hint}>JPEG, PNG or WebP · <span>Up to 10 MB</span></span>
          </div>
        </div>

        {showLocationHint && (
          <p className={photo.privacy}>
            <MapPinOff size={17} aria-hidden />
            Photos can include location data. Turn off Location in sharing options or remove it before uploading.
          </p>
        )}

        {phase === "uploading" ? (
          <div
            className={styles.progress}
            aria-label="Profile picture upload progress"
            role="progressbar"
            aria-valuenow={imageProgress}
          >
            <span style={{ width: `${imageProgress}%` }} />
          </div>
        ) : phase === "processing" ? <p role="status">Checking your profile picture…</p> : null}

        {error && <p role="alert" className={action === "changed" || action === "pending" ? styles.hint : styles.error}>
          {error}
        </p>}
        <div className={`${styles.formFooter} ${photo.actions}`}>
          {busy && <button type="button" onClick={() => upload.current?.abort()}>
            {phase === "processing" ? "Stop waiting" : "Cancel upload"}
          </button>}
          {!busy && action === "changed" && <button type="button" onClick={onClose}>Keep current photo</button>}
          <button disabled={!imageFile || busy} type="submit">{busy ? "Saving…" : labels[action]}</button>
        </div>
      </form>
    </Modal>
  );
}
