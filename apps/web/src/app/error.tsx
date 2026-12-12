"use client";

import Link from "next/link";
import { TopNav } from "./top-nav";
import styles from "./page.module.css";

export default function PageError({ retry }: { retry: () => void }) {
  return (
    <main>
      <TopNav />
      <section className={styles.library}>
        <div className={styles.intro}>
          <h1>Couldn’t load this page</h1>
          <p>Check your connection and try again.</p>
          <button className={styles.retry} onClick={retry}>
            Try again
          </button>
          <Link href="/">Home</Link>
        </div>
      </section>
    </main>
  );
}
