"use client";

import { useEffect, useState } from "react";
import { isAuthSessionLoading, useAuth } from "@/features/auth/auth-provider";
import { signOutCurrentUser } from "@/lib/auth-client";
import { CreateAccountForm } from "./create-account-form";
import styles from "./page.module.css";
import { SignInForm } from "./sign-in-form";

export function AuthFlow({
  onReady,
  signup = false,
}: {
  onReady: () => void;
  signup?: boolean;
}) {
  const { session, refreshAccount } = useAuth();
  const [error, setError] = useState("");

  useEffect(() => {
    if (session.status === "ready") onReady();
  }, [onReady, session.status]);

  async function signOut() {
    try {
      await signOutCurrentUser();
    } catch {
      setError("Could not sign out. Try again.");
    }
  }

  return (
    <div className={styles.flow}>
      {isAuthSessionLoading(session) || session.status === "ready" ? (
        <p role="status">Checking your account…</p>
      ) : session.status === "error" ? (
        <>
          <h1>Can’t load your account</h1>
          <p role="alert">Check your connection and try again.</p>
          <button
            className={styles.primary}
            onClick={() => void refreshAccount({ forceTokenRefresh: true })}
          >
            Try again
          </button>
          <button onClick={signOut}>Sign out</button>
        </>
      ) : session.status === "needs_onboarding" ? (
        <CreateAccountForm key={session.firebaseUser.uid} onSignOut={signOut} />
      ) : (
        <SignInForm signup={signup} />
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
