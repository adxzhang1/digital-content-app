import { SavedGrid } from "@/features/social/saved-grid";
import { originals } from "@/features/discover/catalog";
import { Bookmark, LockKeyhole } from "lucide-react";
import styles from "@/features/social/saved-grid.module.css";

export const metadata = { title: "Saved", robots: { index: false } };

export default function SavedPage() {
  return (
    <main className={styles.page}>
      <header className={styles.heading}>
        <h1>Saved<Bookmark aria-hidden fill="currentColor" strokeWidth={1.5} /></h1>
        <span><LockKeyhole size={14} aria-hidden /> Private</span>
      </header>
      <SavedGrid samples={originals} />
    </main>
  );
}
