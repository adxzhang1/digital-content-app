import type { ReactNode } from "react";
import styles from "./profile-layout.module.css";

export function ProfileLayout({ children }: { children: ReactNode }) {
  return (
    <main className={styles.page}>
      <div className={styles.content}>{children}</div>
    </main>
  );
}
