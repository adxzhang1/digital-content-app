"use client";

import Link from "next/link";
import { Suspense } from "react";
import { useAuth } from "@/features/auth/auth-provider";
import { Following } from "./following";
import { useRouter } from "next/navigation";
import { TopNav } from "./top-nav";
import styles from "./page.module.css";

function Lookup() {
  const router = useRouter();

  return (
    <form
      className={styles.lookup}
      onSubmit={(event) => {
        event.preventDefault();
        const name = String(new FormData(event.currentTarget).get("username"))
          .trim()
          .replace(/^@/, "")
          .toLowerCase();
        router.push(`/profiles/${encodeURIComponent(name)}`);
      }}
    >
      <span aria-hidden="true">@</span>
      <input
        aria-label="Creator username"
        autoCapitalize="none"
        name="username"
        pattern={String.raw`\s*@?[a-zA-Z0-9][a-zA-Z0-9\-]{2,30}[a-zA-Z0-9]\s*`}
        placeholder="Creator username"
        required
        spellCheck={false}
        title="Use 4–32 letters, numbers or hyphens. Start and end with a letter or number."
      />
      <button type="submit">
        View profile <span aria-hidden="true">→</span>
      </button>
    </form>
  );
}

export default function HomePage() {
  const { session } = useAuth();
  if (session.status === "ready")
    return (
      <main>
        <TopNav />
        <section className={styles.library}>
          <div className={styles.libraryHeader}>
            <h1>Following</h1>
            <Lookup />
          </div>
          <Suspense fallback={<p role="status">Loading…</p>}>
            <Following />
          </Suspense>
        </section>
      </main>
    );
  return (
    <main>
      <TopNav />
      <section className={styles.hero}>
        <div>
          <h1>
            Get closer to <em>your creators.</em>
          </h1>
          <p>
            Find a creator by username and subscribe to keep up with their
            photos and videos.
          </p>
          <Lookup />
          <Link className={styles.signup} href="/auth?mode=signup">
            Create your own profile →
          </Link>
        </div>
        <div aria-hidden="true" className={styles.art}>
          <svg viewBox="0 0 400 480">
            <defs>
              <linearGradient id="sky" x2="0" y2="1">
                <stop stopColor="#9287ef" />
                <stop offset=".65" stopColor="#ffb8a1" />
              </linearGradient>
              <filter id="grain">
                <feTurbulence
                  baseFrequency=".65"
                  numOctaves="3"
                  stitchTiles="stitch"
                />
              </filter>
            </defs>
            <path fill="url(#sky)" d="M0 0h400v480H0z" />
            <circle cx="244" cy="184" r="83" fill="#ffebbc" />
            <path fill="#e68189" d="M0 300Q140 237 184 241T400 164V480H0Z" />
            <path fill="#9558a6" d="M0 193C107 194 195 336 400 291V480H0Z" />
            <path fill="#523895" d="M0 357C200 300 300 330 400 230V480H0Z" />
            <path fill="#261e5a" d="M0 297C150 384 275 347 400 465V480H0Z" />
            <path filter="url(#grain)" opacity=".24" d="M0 0h400v480H0z" />
          </svg>
        </div>
      </section>
    </main>
  );
}
