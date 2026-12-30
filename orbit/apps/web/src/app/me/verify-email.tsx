import { useState } from "react";
import { sendEmailVerification, type User } from "firebase/auth";
import { MailCheck } from "lucide-react";
import { authMessage } from "@/features/auth/flow";
import styles from "./page.module.css";

export function VerifyEmail({ user, onVerified }: { user: User; onVerified: () => void }) {
  const [pending, setPending] = useState<"send" | "check" | null>(null);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");

  async function verify(action: "send" | "check") {
    if (pending) return;
    setPending(action);
    setError("");
    try {
      if (action === "send") {
        await sendEmailVerification(user);
        setSent(true);
      } else {
        await user.reload();
        if (!user.emailVerified) {
          setError("Your email is still unverified. Open the link in your inbox, then check again.");
          return;
        }
        // The authorizer checks the claim in the ID token used for uploads.
        // A reloaded user record alone may still carry the previous token.
        await user.getIdToken(true);
        onVerified();
      }
    } catch (error) {
      setError(authMessage(error));
    } finally {
      setPending(null);
    }
  }

  return (
    <section className={styles.verify} aria-label="Email verification">
      <h2><MailCheck size={18} /> Verify your email</h2>
      <p role="status">
        {sent ? `Open the link we sent to ${user.email}, then check again here.`
          : `Confirm ${user.email} to publish posts, change your photo and connect payouts.`}
      </p>
      <div className={styles.actions}>
        <button className={styles.button} disabled={Boolean(pending)} onClick={() => verify("send")}>
          {pending === "send" ? "Sending…" : sent ? "Resend email" : "Send verification email"}
        </button>
        <button className={styles.button} disabled={Boolean(pending)} onClick={() => verify("check")}>
          {pending === "check" ? "Checking…" : "Check verification"}
        </button>
      </div>
      {error && <p role="alert" className={styles.error}>{error}</p>}
    </section>
  );
}
