import { SavedGrid } from "@/features/social/saved-grid";
import { originals } from "@/features/discover/catalog";
import styles from "../explore/explore.module.css";

export const metadata = { title: "Saved", robots: { index: false } };

export default function SavedPage() {
  return (
    <main className={styles.page}>
      <h1>Saved</h1>
      <SavedGrid samples={originals} />
    </main>
  );
}
