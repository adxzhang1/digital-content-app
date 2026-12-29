"use client";

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { isAuthSessionLoading, useAuth } from "@/features/auth/auth-provider";
import { authDestination } from "@/features/auth/flow";
import { signOutCurrentUser } from "@/lib/auth-client";
import { KeyboardGuide } from "@/ui/keyboard-guide";
import { CreateAccountForm } from "./create-account-form";
import styles from "./page.module.css";
import { SignInForm } from "./sign-in-form";

export function AuthFlow() {
  const router = useRouter();
  const params = useSearchParams();
  const mode = params.get("mode");
  const destination = authDestination(params.get("next") ?? "/");
  const { session, refreshAccount } = useAuth();
  const [error, setError] = useState("");

  useEffect(() => {
    if (session.status !== "ready") return;
    // The CDN resolves dynamic usernames to the exported profile shell.
    if (destination.startsWith("/profiles/")) {
      window.location.replace(destination);
    } else {
      router.replace(destination);
    }
  }, [destination, router, session.status]);

  async function signOut() {
    try {
      await signOutCurrentUser();
    } catch {
      setError("Could not sign out. Try again.");
    }
  }

  return (
    <div className={styles.flow}>
      <KeyboardGuide />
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
        <SignInForm key={mode} signup={mode === "signup"} />
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
