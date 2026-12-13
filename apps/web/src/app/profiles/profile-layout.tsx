import type { ReactNode } from "react";
import { TopNav } from "../top-nav";
import styles from "./profile-layout.module.css";

export function ProfileLayout({ children }: { children: ReactNode }) {
  return (
    <main className={styles.page}>
      <TopNav />
      <div className={styles.content}>{children}</div>
    </main>
  );
}
