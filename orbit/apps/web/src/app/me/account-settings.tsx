"use client";

import { useState } from "react";
import { KeyRound, LogOut, UserRoundMinus } from "lucide-react";
import Link from "next/link";
import { useAuth } from "@/features/auth/auth-provider";
import { authMessage } from "@/features/auth/flow";
import { requestPasswordReset, signOutCurrentUser } from "@/lib/auth-client";
import { CopyLink } from "@/ui/copy-link";
import { Modal } from "@/ui/modal";
import styles from "./account-settings.module.css";

export function AccountSettings({ onClose }: { onClose: () => void }) {
  const { account } = useAuth();
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");
  async function perform(action: "reset" | "logout") {
    if (!account) return;
    setPending(true);
    setError("");
    try {
      if (action === "logout") await signOutCurrentUser();
      else {
        await requestPasswordReset(account.email);
        setSent(true);
      }
    } catch (error) {
      setError(authMessage(error));
    } finally {
      setPending(false);
    }
  }
  return (
    <Modal title="Account settings" onClose={onClose}>
      <div className={styles.account}>
        <div className={styles.identity}>
          <strong>@{account?.username}</strong>
          <p>{account?.email}</p>
          {account && (
            <CopyLink
              label="Copy profile link"
              path={"/profiles/" + account.username + "/"}
            />
          )}
        </div>
        {sent ? (
          <p role="status">Check your email for a password reset link.</p>
        ) : (
          <button disabled={pending} onClick={() => void perform("reset")}>
            <KeyRound size={18} aria-hidden="true" /> Email me a password reset link
          </button>
        )}
        <Link href="/help/?category=CLOSURE" onClick={onClose}>
          <UserRoundMinus size={18} aria-hidden /> Request account closure
        </Link>
        <button className={styles.logout} disabled={pending} onClick={() => void perform("logout")}>
          <LogOut size={18} aria-hidden="true" /> Sign out
        </button>
        {error && <p role="alert">{error}</p>}
      </div>
    </Modal>
  );
}
