"use client";

import type { FormEvent } from "react";
import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import {
  updateCurrentProfile,
  type Profile,
} from "@/features/profile/profile-api";
import { Modal } from "../../modal";
import { KeyboardGuide } from "../../keyboard-guide";
import styles from "../page.module.css";

type EditProfileFormProps = {
  bio: string;
  displayName: string;
  onClose: () => void;
  onUpdated: (profile: Profile) => void;
};

export function EditProfileForm({
  bio,
  displayName,
  onClose,
  onUpdated,
}: EditProfileFormProps) {
  const [displayNameInput, setDisplayNameInput] = useState(displayName);
  const [bioInput, setBioInput] = useState(bio);
  const [error, setError] = useState("");
  const updateProfileMutation = useMutation({
    mutationFn: () =>
      updateCurrentProfile({
        bio: bioInput,
        displayName: displayNameInput,
      }),
    onSuccess: (updatedProfile) => {
      setError("");
      onUpdated(updatedProfile);
    },
    onError: (error) => {
      setError(
        error instanceof Error ? error.message : "Could not update profile.",
      );
    },
  });

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    updateProfileMutation.mutate();
  }

  function close() {
    if (updateProfileMutation.isPending) return;
    if (
      (displayNameInput !== displayName || bioInput !== bio) &&
      !window.confirm("Discard your changes?")
    )
      return;
    onClose();
  }

  return (
    <Modal title="Edit profile" onClose={close}>
      <form className={styles.form} onSubmit={handleSubmit}>
        <KeyboardGuide />
        <label>
          Display name
          <input
            disabled={updateProfileMutation.isPending}
            maxLength={80}
            onChange={(event) => setDisplayNameInput(event.target.value)}
            placeholder="Display name"
            required
            value={displayNameInput}
          />
        </label>

        <label>
          Bio
          <textarea
            disabled={updateProfileMutation.isPending}
            maxLength={160}
            onChange={(event) => setBioInput(event.target.value)}
            placeholder="Bio"
            rows={4}
            value={bioInput}
          />
          <small>{bioInput.length} / 160</small>
        </label>

        <div className={styles.formFooter}>
          <p role="alert" className={error ? styles.error : styles.idle}>
            {error}
          </p>
          <button
            disabled={
              updateProfileMutation.isPending || !displayNameInput.trim()
            }
            type="submit"
          >
            {updateProfileMutation.isPending ? "Saving..." : "Save"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
