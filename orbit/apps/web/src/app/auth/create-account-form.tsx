"use client";

import { useState, type FormEvent } from "react";
import { completeOnboarding, UsernameTakenError } from "@/features/auth/account-api";
import { useAuth } from "@/features/auth/auth-provider";
import { displayNameLimit, usernamePattern } from "@digital-content/core/profiles";

type SetupError = { field?: "username" | "displayName"; message: string };

export function CreateAccountForm({ onSignOut }: { onSignOut: () => void }) {
  const auth = useAuth();
  const [username, setUsername] = useState("");
  const [error, setError] = useState<SetupError>();
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const displayName = String(
      new FormData(event.currentTarget).get("displayName"),
    ).trim();
    if (!displayName) return setError({ field: "displayName", message: "Enter your display name." });
    if (!usernamePattern.test(username)) {
      return setError({
        field: "username",
        message: "Use 4–32 letters, numbers or hyphens. Start and end with a letter or number.",
      });
    }
    setPending(true);
    setError(undefined);
    try {
      await completeOnboarding({ username, displayName });
      const state = await auth.refreshAccount({ forceTokenRefresh: true });
      if (state !== "ready")
        setError({ message: "Your profile was saved. Reload to finish signing in." });
    } catch (error) {
      setError({
        field: error instanceof UsernameTakenError ? "username" : undefined,
        message: error instanceof Error && !(error instanceof TypeError)
          ? error.message
          : "Could not save your profile. Check your connection and try again.",
      });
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
            aria-invalid={error?.field === "displayName" || undefined}
            aria-describedby={error?.field === "displayName" ? "setup-error" : undefined}
            required
            maxLength={displayNameLimit}
            disabled={pending}
            onChange={(event) => {
              if (error?.field === "displayName" && event.target.value.trim()) setError(undefined);
            }}
          />
        </label>
        <label>
          Username
          <input
            name="username"
            placeholder="your-username"
            maxLength={32}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            autoComplete="username"
            aria-invalid={error?.field === "username" || undefined}
            aria-describedby={error?.field === "username" ? "setup-error username-tip" : "username-tip"}
            required
            value={username}
            disabled={pending}
            onChange={(event) => {
              const next = event.target.value.trim().toLowerCase().replace(/^@/, "");
              if (error?.field === "username" && next !== username) setError(undefined);
              setUsername(next);
            }}
          />
        </label>
        <small id="username-tip">
          Permanent username. <span>4–32 letters, digits or hyphens.</span>
        </small>
        {error && <p role="alert" id="setup-error">{error.message}</p>}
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
