"use client";

import { bioLimit, displayNameLimit } from "@digital-content/core/profiles";
import type { FormEvent } from "react";
import { useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useAuth } from "@/features/auth/auth-provider";
import { firebaseAuth } from "@/lib/firebase";
import { updateCurrentProfile } from "@/features/profile/profile-api";
import type { Profile } from "@/features/profile/profile-data";
import { Modal } from "@/ui/modal";
import { KeyboardGuide } from "@/ui/keyboard-guide";
import { useUnsavedEditor } from "../use-unsaved-editor";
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
  const { account, firebaseUser } = useAuth();
  const [displayNameInput, setDisplayNameInput] = useState(displayName);
  const [bioInput, setBioInput] = useState(bio);
  // Match the profile endpoint's normalization before deciding to write.
  const next = { displayName: displayNameInput.trim(), bio: bioInput.trim() };
  const dirty = next.displayName !== displayName.trim() || next.bio !== bio.trim();
  const submitting = useRef(false);
  const update = useMutation({
    gcTime: 0,
    mutationFn: async (values: typeof next) => {
      if (!firebaseUser || firebaseAuth.currentUser !== firebaseUser) throw new Error("Your account changed.");
      const saved = await updateCurrentProfile(values);
      if (firebaseAuth.currentUser !== firebaseUser || saved.profileId !== account?.profileId) {
        throw new Error("Couldn’t verify the updated profile.");
      }
      return saved;
    },
    onSettled: () => { submitting.current = false; },
  });
  const busy = update.isPending;
  const canSave = dirty && !!next.displayName && !busy;
  useUnsavedEditor(dirty, busy, "Leave while saving your profile? Your changes may still be saved.");

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSave || submitting.current) return;
    submitting.current = true;
    // Per-call callbacks are detached if the editor unmounts during the request.
    update.mutate(next, { onSuccess: onUpdated });
  }

  function close() {
    if (busy || submitting.current) return;
    if (!dirty || window.confirm("Discard your profile changes?")) onClose();
  }

  return (
    <Modal title="Edit profile" onClose={close}>
      <form className={styles.form} onSubmit={handleSubmit}>
        <KeyboardGuide />
        <label>
          Display name
          <input
            disabled={busy}
            maxLength={displayNameLimit}
            onChange={(event) => {
              if (update.isError) update.reset();
              setDisplayNameInput(event.target.value);
            }}
            aria-invalid={!next.displayName}
            placeholder="Display name"
            required
            value={displayNameInput}
          />
          {!next.displayName && <small>Enter a display name.</small>}
        </label>

        <label>
          Bio
          <textarea
            disabled={busy}
            maxLength={bioLimit}
            onChange={(event) => {
              if (update.isError) update.reset();
              setBioInput(event.target.value);
            }}
            placeholder="Bio"
            rows={4}
            value={bioInput}
          />
          <small>{bioInput.length} / {bioLimit}</small>
        </label>

        <div className={styles.formFooter}>
          <p role="alert" className={update.isError ? styles.error : undefined}>
            {update.error instanceof TypeError
              ? "Couldn’t save your profile. Check your connection and try again."
              : update.error?.message}
          </p>
          <button disabled={!canSave} type="submit">
            {busy ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
