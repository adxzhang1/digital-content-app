"use client";

import { useState, type FormEvent } from "react";
import { Eye, EyeOff } from "lucide-react";
import { authFeedback, type AuthFeedback } from "@/features/auth/flow";
import {
  createFirebaseUser,
  requestPasswordReset,
  signInWithPassword,
} from "@/lib/auth-client";
import styles from "./page.module.css";

type Mode = "login" | "signup" | "reset" | "sent";

export function SignInForm({ signup }: { signup: boolean }) {
  const [mode, setMode] = useState<Mode>(signup ? "signup" : "login");
  const [email, setEmail] = useState("");
  const [visible, setVisible] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<AuthFeedback>();
  const emailError = error?.field === "email" || error?.field === "credentials";
  const passwordError = error?.field === "password" || error?.field === "credentials";

  function changeMode(next: Mode) {
    setError(undefined);
    setVisible(false);
    setMode(next);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const password = String(
      new FormData(event.currentTarget).get("password") ?? "",
    );
    setPending(true);
    setError(undefined);
    try {
      if (mode === "reset") {
        await requestPasswordReset(email);
        changeMode("sent");
      } else if (mode === "signup") {
        await createFirebaseUser(email.trim(), password);
      } else {
        await signInWithPassword(email.trim(), password);
      }
    } catch (error) {
      setError(authFeedback(error));
    } finally {
      setPending(false);
    }
  }

  const login = mode === "login";
  const creating = mode === "signup";
  const action = login
    ? "Sign in"
    : creating
      ? "Create account"
      : "Send reset link";
  return (
    <>
      <h1 aria-live="polite">
        {login
          ? "Welcome back"
          : creating
            ? "Create your account"
            : mode === "sent"
              ? "Check your inbox"
              : "Reset password"}
      </h1>
      <p>
        {login ? (
          "Sign in to see new work from the creators you follow and revisit your saved posts."
        ) : creating ? (
          "Start with email, then choose a username."
        ) : mode === "sent" ? (
          <>
            If an account exists for <strong>{email}</strong>, you’ll receive a
            password reset link. Check your spam folder too.
          </>
        ) : (
          "Enter your account email to request a reset link."
        )}
      </p>
      {mode !== "sent" && (
        <form onSubmit={submit} method="post">
          <label>
            Email address
            <input
              type="email"
              name="email"
              required
              spellCheck={false}
              autoCapitalize="none"
              autoCorrect="off"
              autoComplete="email"
              aria-invalid={emailError || undefined}
              aria-describedby={emailError ? "sign-in-error" : undefined}
              placeholder="you@example.com"
              value={email}
              disabled={pending}
              onChange={(event) => {
                const next = event.target.value;
                if (emailError && next.trim().toLowerCase() !== email.trim().toLowerCase()) {
                  setError(undefined);
                }
                setEmail(next);
              }}
            />
          </label>
          {(creating || login) && (
            <>
              <div className={styles.password} key={mode}>
                <label htmlFor="password">Password</label>
                <input
                  id="password"
                  type={visible ? "text" : "password"}
                  name="password"
                  required
                  minLength={creating ? 8 : undefined}
                  aria-invalid={passwordError || undefined}
                  aria-describedby={
                    [passwordError && "sign-in-error", creating && "password-tip"].filter(Boolean).join(" ") || undefined
                  }
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  autoComplete={creating ? "new-password" : "current-password"}
                  disabled={pending}
                  onChange={() => {
                    if (passwordError) setError(undefined);
                  }}
                />
                <button
                  type="button"
                  onClick={() => setVisible(!visible)}
                  aria-label={visible ? "Hide password" : "Show password"}
                  disabled={pending}
                >
                  {visible ? <EyeOff size={18} aria-hidden /> : <Eye size={18} aria-hidden />}
                </button>
              </div>
              {creating ? (
                <small id="password-tip">Use at least 8 characters.</small>
              ) : (
                <button
                  className={styles.forgot}
                  disabled={pending}
                  type="button"
                  onClick={() => changeMode("reset")}
                >
                  Forgot password?
                </button>
              )}
            </>
          )}
          {error && <p role="alert" id="sign-in-error">{error.message}</p>}
          <button type="submit" disabled={pending}>
            {pending ? "Please wait…" : action}
          </button>
        </form>
      )}
      <p className={styles.switch}>
        {login ? "New here? " : creating ? "Already have an account? " : ""}
        <button
          disabled={pending}
          onClick={() => changeMode(login ? "signup" : "login")}
        >
          {login ? "Create account" : creating ? "Sign in" : "Back to sign in"}
        </button>
      </p>
    </>
  );
}
