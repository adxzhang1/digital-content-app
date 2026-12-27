import { Workspace } from "@/features/moderation/workspace";
import styles from "@/features/moderation/moderation.module.css";

export const metadata = {
  title: "Moderation",
  robots: { index: false, follow: false },
};

export default function ModerationPage() {
  return (
    <main className={styles.page}>
      <h1>Moderation</h1>
      <Workspace />
    </main>
  );
}
