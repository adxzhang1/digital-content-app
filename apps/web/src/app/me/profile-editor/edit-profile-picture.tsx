"use client";

import type { FormEvent } from "react";
import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { useMutation } from "@tanstack/react-query";
import { useAuth } from "@/features/auth/auth-provider";
import { maxPhotoBytes } from "@/features/create-post/media";
import {
  completeProfilePictureUpload,
  createProfilePictureUpload,
  uploadProfilePictureFile,
  waitForProfilePicture,
  type PictureSession,
  type Profile,
} from "@/features/profile/profile-api";
import { Modal } from "../../modal";
import styles from "../page.module.css";

type EditProfilePictureProps = {
  onClose: () => void;
  onUpdated: (profile: Profile) => void;
  username: string;
};

export function EditProfilePicture({
  onClose,
  onUpdated,
  username,
}: EditProfilePictureProps) {
  const { firebaseUser } = useAuth();
  const upload = useRef<AbortController | null>(null);
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreviewUrl, setImagePreviewUrl] = useState("");
  const [imageProgress, setImageProgress] = useState(0);
  const [error, setError] = useState("");
  const imagePreviewUrlRef = useRef("");
  const updateImageMutation = useMutation({
    gcTime: 0,
    mutationFn: async (session: PictureSession) => {
      if (!imageFile) {
        throw new Error("Choose a profile picture.");
      }

      setImageProgress(0);
      const uploadData = await createProfilePictureUpload(imageFile, session);

      await uploadProfilePictureFile(
        imageFile,
        uploadData.upload,
        session,
        setImageProgress,
      );
      const profilePicture = await completeProfilePictureUpload(uploadData.imageId, session);

      return waitForProfilePicture({
        imageId: profilePicture.imageId,
        username,
      }, session);
    },
    onSuccess: (updatedProfile) => {
      setError("");
      onUpdated(updatedProfile);
    },
    onError: (error) => {
      setError(
        error instanceof Error
          ? error.message
          : "Could not update profile picture.",
      );
    },
  });

  useEffect(() => {
    return () => {
      upload.current?.abort();
      if (imagePreviewUrlRef.current) {
        URL.revokeObjectURL(imagePreviewUrlRef.current);
      }
    };
  }, []);

  function handleImageChange(file: File | undefined) {
    if (!file) {
      return;
    }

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
    setError("");
    if (imagePreviewUrlRef.current) {
      URL.revokeObjectURL(imagePreviewUrlRef.current);
    }

    const previewUrl = URL.createObjectURL(file);

    imagePreviewUrlRef.current = previewUrl;
    setImageFile(file);
    setImagePreviewUrl(previewUrl);
    setImageProgress(0);
    setError("");
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (!firebaseUser || updateImageMutation.isPending) return;
    upload.current = new AbortController();
    updateImageMutation.mutate({ uid: firebaseUser.uid, signal: upload.current.signal });
  }

  function close() {
    if (updateImageMutation.isPending) return;
    if (imageFile && !window.confirm("Discard your changes?")) return;
    onClose();
  }

  return (
    <Modal title="Edit profile picture" onClose={close}>
      <form className={styles.form} onSubmit={handleSubmit}>
        <label>
          Choose a JPEG, PNG or WebP photo up to 10 MB
          <input
            disabled={updateImageMutation.isPending}
            accept="image/jpeg,image/png,image/webp"
            aria-label="Profile picture"
            onChange={(event) => handleImageChange(event.target.files?.[0])}
            type="file"
          />
        </label>

        {imagePreviewUrl ? (
          <div className={styles.profilePicturePreview}>
            <Image alt="" src={imagePreviewUrl} width={112} height={112} />
          </div>
        ) : null}

        {updateImageMutation.isPending ? (
          <div
            className={styles.progress}
            aria-label="Profile picture upload progress"
          >
            <span style={{ width: `${imageProgress}%` }} />
          </div>
        ) : null}

        <div className={styles.formFooter}>
          <p role="alert" className={error ? styles.error : styles.idle}>
            {error}
          </p>
          <button
            disabled={!imageFile || updateImageMutation.isPending}
            type="submit"
          >
            {updateImageMutation.isPending ? "Saving..." : "Save"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
