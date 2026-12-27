"use client";

import { useState, type FormEvent } from "react";
import { Eye, EyeOff, LockKeyhole, MailCheck, UserRoundPlus } from "lucide-react";
import { authMessage } from "@/features/auth/flow";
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
  const [error, setError] = useState("");

  function changeMode(next: Mode) {
    setError("");
    setVisible(false);
    setMode(next);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const password = String(
      new FormData(event.currentTarget).get("password") ?? "",
    );
    setPending(true);
    setError("");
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
      setError(authMessage(error));
    } finally {
      setPending(false);
    }
  }

  const login = mode === "login";
  const creating = mode === "signup";
  const Icon = creating ? UserRoundPlus : mode === "sent" ? MailCheck : LockKeyhole;
  const action = login
    ? "Sign in"
    : creating
      ? "Create account"
      : "Send reset link";
  return (
    <>
      <div className={styles.badge}><Icon aria-hidden size={22} /></div>
      <h1>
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
          "Sign in to Orbit to follow creators and unlock exclusive posts."
        ) : creating ? (
          "Start with your email. Next, choose your username."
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
        <form onSubmit={submit}>
          <label>
            Email address
            <input
              type="email"
              name="email"
              required
              spellCheck={false}
              autoCapitalize="none"
              autoComplete="email"
              placeholder="you@example.com"
              value={email}
              disabled={pending}
              onChange={(e) => setEmail(e.target.value)}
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
                  autoComplete={creating ? "new-password" : "current-password"}
                  disabled={pending}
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
                <small>Use at least 8 characters.</small>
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
          {error && <p role="alert">{error}</p>}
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
