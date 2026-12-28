import { Suspense } from "react";
import Link from "next/link";
import { ChevronDown } from "lucide-react";
import { SupportInbox } from "@/features/support/inbox";
import styles from "./page.module.css";

export const metadata = { title: "Help & support", robots: { index: false } };

export default function HelpPage() {
  return (
    <main className={styles.page}>
      <header className={styles.intro}>
        <div>
          <h1>Help &amp; support</h1>
          <p>We can’t guarantee a response time. Please don’t use this page for emergencies.</p>
        </div>
        <Postcard />
      </header>
      <div className={styles.columns}>
        <Suspense fallback={<p role="status">Checking your account…</p>}>
          <SupportInbox />
        </Suspense>
        <Questions />
      </div>
    </main>
  );
}

function Questions() {
  const questions = [
    ["How do I reset my password?", <>
      On the <Link href="/auth/?next=%2Fhelp%2F">sign-in page</Link>, choose <strong>Forgot password?</strong> and
      enter your account email. If you’re signed in, open Account settings in <Link href="/me/">Creator Studio</Link> to
      request a reset link.
    </>],
    ["Where do I manage payments?", <>
      Open <Link href="/me/subscriptions/">Memberships</Link> to manage a subscription or cancel renewal through Stripe
      when available. Sending a support request won’t change billing.
    </>],
    ["How do I report a post or comment?", <>
      Open the three-dot menu and choose <strong>Report post</strong> or, for a locked post’s public line,
      {" "}<strong>Report preview</strong>. The flag next to a comment
      reports that comment. If you need help removing your own comment on a post you can no longer open,
      send a Safety and privacy request with the creator’s handle or post link. See our{" "}
      <Link href="/about/#community">community guidelines</Link>.
    </>],
    ["Can I appeal a moderation decision?", <>
      Yes. Open <Link href="/activity/?notices=1">Activity → Notices</Link> and choose <strong>Appeal decision</strong>.
      {" "}Select <strong>Insert case ID</strong> or paste a copy from the notice. Explain why you want a review.
      Notices expire after 60 days. If you can’t find one, open <Link href="/help/?category=APPEAL">Moderation appeal</Link>
      {" "}and include the approximate date, what changed and a post link if you have it.
    </>],
    ["How do I request account closure?", <>
      Send an <Link href="/help/?category=CLOSURE">account closure request</Link> for manual review.
      Sending it won’t close your account, delete data or cancel memberships.
      Manage renewals separately in <Link href="/me/subscriptions/">Memberships</Link>.
    </>],
    ["Who can see my messages?", <>
      Only you and Orbit support can read these requests. Check back here for replies.
      Each conversation expires 90 days after its last update. Withdrawing a request clears its messages.
    </>],
  ] as const;
  return (
    <section className={styles.questions} aria-label="Frequently asked questions">
      <h2>Common questions</h2>
      {questions.map(([question, answer]) => (
        <details key={question}>
          <summary>{question}<ChevronDown size={18} aria-hidden /></summary>
          <p>{answer}</p>
        </details>
      ))}
    </section>
  );
}

function Postcard() {
  return (
    <svg aria-hidden="true" viewBox="0 0 180 92" className={styles.stamp}>
      <g transform="rotate(7 116 48)">
        <rect x="71" y="9" width="94" height="72" fill="var(--surface)" stroke="var(--border)" />
        <rect x="78" y="16" width="80" height="58" fill="var(--accent)" />
        <circle cx="118" cy="45" r="17" fill="var(--surface-muted)" />
        <ellipse cx="118" cy="45" rx="30" ry="8" transform="rotate(-26 118 45)"
          stroke="var(--coral)" strokeWidth="3" fill="none" />
        <circle cx="130" cy="26" r="4" fill="var(--coral)" />
      </g>
      <g fill="none" stroke="currentColor" strokeWidth="1.5">
        {[36, 44, 52].map(y => <path key={y} transform={"translate(0 " + y + ")"}
          d="M2 6C17 6 17-3 32-3S47 6 62 6S77-3 92-3" />)}
      </g>
    </svg>
  );
}
