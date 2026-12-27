import { Bookmark, Copy, UserRoundPlus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Modal } from "@/app/modal";
import type { AppAccount } from "@/features/auth/account-api";
import { copyGuestSaves, useEditorial } from "./editorial";
import styles from "./guest-originals.module.css";

export type OriginalRef = {
  postId: string;
  profile: { profileId: string; username: string };
  caption?: string;
};

export function GuestOriginals({ account, samples }: {
  account: AppAccount;
  samples: readonly OriginalRef[];
}) {
  const { collection: guest } = useEditorial();
  const { collection: mine } = useEditorial(account.userId);
  const [selection, setSelection] = useState<string[] | null>(null);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState<string[]>([]);

  // Only the public catalog supplies labels and eligible IDs. Never render
  // anything a guest typed, even when someone opens the review dialog.
  const profiles = new Map(samples.map(({ profile }) => [profile.profileId, profile.username]));
  const choices = [
    ...Array.from(profiles, ([id, username]) => ({ id, title: "Follow @" + username, caption: "" })),
    ...samples.map(post => ({
      id: post.postId, title: "Save post by @" + post.profile.username, caption: post.caption,
    })),
  ].filter(({ id }) => guest[id]?.saved && !mine[id]?.saved);
  const selected = choices.filter(item => selection?.includes(item.id)).map(item => item.id);

  function copy() {
    try {
      setCopied(copyGuestSaves(account.userId, selected));
      setSelection(null);
    } catch {
      setError("Couldn’t copy these items. Check your browser’s storage settings and try again.");
    }
  }

  if (!choices.length && !copied.length && !selection) return null;
  return (
    <div className={styles.importer}>
      {copied.length > 0 && (
        <span role="status">
          Copied for @{account.username} in this browser.{" "}
          {copied.some(id => profiles.has(id)) && <Link href="/?tab=following">Open Following</Link>}
        </span>
      )}
      {choices.length > 0 && (
        <button type="button" aria-haspopup="dialog" onClick={() => {
          setSelection([]);
          setError("");
          setCopied([]);
        }}>
          <Copy size={16} aria-hidden /> Import guest Originals
        </button>
      )}
      {selection && (
        <Modal title="Import guest Originals" onClose={() => setSelection(null)}>
          <p>
            On a shared device, some items may belong to someone else.
            Choose your own saves and follows to copy for <strong>@{account.username}</strong> in this browser.
          </p>
          <div className={styles.choices}>
            {!choices.length && <p role="status">No guest items are available to copy.</p>}
            {choices.map(({ id, title, caption }) => (
              <label key={id}>
                {profiles.has(id) ? <UserRoundPlus size={18} aria-hidden /> : <Bookmark size={18} aria-hidden />}
                <span>{title}{caption && <small>{caption}</small>}</span>
                <input type="checkbox" checked={selection.includes(id)} onChange={event => {
                  setSelection(event.target.checked ? [...selection, id] : selection.filter(value => value !== id));
                }} />
              </label>
            ))}
          </div>
          <p>Guest items stay in place. Likes and notes stay separate.</p>
          {error && <p role="alert">{error}</p>}
          <button className={styles.copy} type="button" disabled={!selected.length} onClick={copy}>
            Copy selected{selected.length ? ` (${selected.length})` : ""}
          </button>
        </Modal>
      )}
    </div>
  );
}
