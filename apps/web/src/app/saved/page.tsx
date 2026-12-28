import { SavedGrid } from "@/features/social/saved-grid";
import { originals } from "@/features/discover/catalog";
import styles from "@/features/social/saved-grid.module.css";

export const metadata = { title: "Saved", robots: { index: false } };

export default function SavedPage() {
  return (
    <main className={styles.page}>
      <SavedGrid samples={originals} />
    </main>
  );
}
