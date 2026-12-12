import Link from "next/link";
import { TopNav } from "./top-nav";
import styles from "./page.module.css";

export default function NotFound() {
  return (
    <main>
      <TopNav />
      <section className={styles.library}>
        <div className={styles.intro}>
          <h1>Page not found</h1>
          <p>Check the creator’s username or try another link.</p>
          <Link href="/">Find a creator →</Link>
        </div>
      </section>
    </main>
  );
}
