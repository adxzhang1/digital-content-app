import { useMutation, useQueryClient } from "@tanstack/react-query";
import { FilePenLine, Film, Image as ImageIcon, Trash2 } from "lucide-react";
import {
  draftsKey, loadDraft, removeDraft, type Draft, type DraftSummary,
} from "@/features/create-post/drafts";
import { audiences } from "@/features/create-post/studio";
import styles from "./page.module.css";

type Props = {
  drafts: DraftSummary[];
  onOpen: (draft?: Draft) => void;
  blocked: boolean;
};

export function DraftList({ drafts, onOpen, blocked }: Props) {
  const client = useQueryClient();
  const action = useMutation({
    networkMode: "always",
    mutationFn: async ({ draft, remove }: { draft: DraftSummary; remove?: boolean }) => {
      if (!remove) return loadDraft(draft.profileId, draft.id);
      await removeDraft(draft.profileId, draft.id);
      await client.invalidateQueries({ queryKey: draftsKey(draft.profileId) });
    },
    onSuccess: draft => { if (draft) onOpen(draft); },
  });

  if (!drafts.length) {
    return (
      <div className={styles.empty}>
        <FilePenLine size={32} />
        <h2>No drafts yet</h2>
        <p>Use Save draft in a new post to keep a copy on this device.</p>
        <button className={styles.button} onClick={() => onOpen()}>{blocked ? "View post status" : "New post"}</button>
      </div>
    );
  }

  return (
    <section className={styles.library} aria-label="Drafts">
      <p className={styles.hint}>
        Drafts are saved only in this browser. Clearing site data removes them.
        {blocked && " Finish the current post before editing a draft."}
      </p>
      {action.isError && <p role="alert" className={styles.error}>Couldn’t access this draft. Reload Studio and try again.</p>}
      <ul className={styles.rows}>
        {drafts.map(draft => (
          <li key={draft.id} className={styles.row}>
            <button disabled={blocked || action.isPending} className={styles.open}
              onClick={() => action.mutate({ draft })}>
              <span className={styles.thumb}>{draft.video ? <Film size={22} /> : <ImageIcon size={22} />}</span>
              <span className={styles.summary}>
                <strong>{draft.caption || draft.publicPreview || "Untitled draft"}</strong>
                <small>{draft.submission ? "Check post status" : new Date(draft.savedAt).toLocaleDateString()} · {audiences[draft.visibility]} · {draft.video
                  ? "Video" : draft.count + (draft.count === 1 ? " photo" : " photos")}</small>
              </span>
            </button>
            <button disabled={blocked || action.isPending} className={styles.icon} aria-label="Delete draft"
              onClick={() => {
                const warning = draft.submission ? " This will not stop publication of an uploaded post." : "";
                if (window.confirm("Delete this draft and its attachments from this device?" + warning)) {
                  action.mutate({ draft, remove: true });
                }
              }}>
              <Trash2 size={18} />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
