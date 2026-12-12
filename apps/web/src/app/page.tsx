"use client";

import { useRouter } from "next/navigation";
import { TopNav } from "./top-nav";
import styles from "./page.module.css";

export default function HomePage() {
  const router = useRouter();

  return (
    <main>
      <TopNav />
      <section className={styles.hero}>
        <div>
          <h1>Get closer to <em>your creators.</em></h1>
          <p>Find a creator by username and subscribe to see their photos and videos.</p>
          <form
            className={styles.lookup}
            onSubmit={(event) => {
              event.preventDefault();
              const name = String(new FormData(event.currentTarget).get("username")).trim().replace(/^@/, "");
              router.push(`/profiles/${encodeURIComponent(name)}`);
            }}
          >
            <span aria-hidden="true">@</span>
            <input
              aria-label="Creator username"
              autoCapitalize="none"
              name="username"
              pattern={String.raw`\s*@?[^@\/\s.][^\/\s]*\s*`}
              placeholder="Creator username"
              required
              spellCheck={false}
              title="Enter a creator username, with or without @"
            />
            <button type="submit">View profile <span aria-hidden="true">→</span></button>
          </form>
        </div>
        <div aria-hidden="true" className={styles.art}>
          <svg viewBox="0 0 400 480">
            <defs>
              <linearGradient id="sky" x2="0" y2="1">
                <stop stopColor="#9287ef" />
                <stop offset=".65" stopColor="#ffb8a1" />
              </linearGradient>
              <filter id="grain">
                <feTurbulence baseFrequency=".65" numOctaves="3" stitchTiles="stitch" />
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
