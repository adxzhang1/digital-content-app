"use client";

import { useState, type FormEvent } from "react";
import { completeOnboarding } from "@/features/auth/account-api";
import { useAuth } from "@/features/auth/auth-provider";
import { usernamePattern } from "@/features/auth/flow";

export function CreateAccountForm({ onSignOut }: { onSignOut: () => void }) {
  const auth = useAuth();
  const [username, setUsername] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const displayName = String(
      new FormData(event.currentTarget).get("displayName"),
    ).trim();
    if (!usernamePattern.test(username))
      return setError(
        "Use 4–32 letters, numbers or hyphens. Start and end with a letter or number.",
      );
    if (!displayName) return setError("Enter your display name.");
    setPending(true);
    setError("");
    try {
      await completeOnboarding({ username, displayName });
      const state = await auth.refreshAccount({ forceTokenRefresh: true });
      if (state !== "ready")
        setError("Your profile was saved. Reload to finish signing in.");
    } catch (error) {
      setError(
        error instanceof Error && !(error instanceof TypeError)
          ? error.message
          : "Could not save your profile. Check your connection and try again.",
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <h1>Set up your profile</h1>
      <p>Signed in as {auth.firebaseUser?.email}</p>
      <form onSubmit={submit}>
        <label>
          Display name
          <input
            name="displayName"
            placeholder="Your name"
            autoComplete="name"
            required
            maxLength={80}
            disabled={pending}
          />
        </label>
        <label>
          Username
          <input
            name="username"
            placeholder="your-username"
            maxLength={32}
            autoCapitalize="none"
            spellCheck={false}
            autoComplete="username"
            aria-describedby="username-tip"
            required
            value={username}
            disabled={pending}
            onChange={(e) =>
              setUsername(e.target.value.trim().toLowerCase().replace(/^@/, ""))
            }
          />
        </label>
        <small id="username-tip">
          Choose a permanent username with 4–32 letters, numbers or hyphens.
        </small>
        {error && <p role="alert">{error}</p>}
        <button type="submit" disabled={pending}>
          {pending ? "Saving…" : "Finish setup"}
        </button>
        <button type="button" disabled={pending} onClick={onSignOut}>
          Use another account
        </button>
      </form>
    </>
  );
}
