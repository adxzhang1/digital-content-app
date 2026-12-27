import { useId, useState } from "react";
import { Globe, Plus } from "lucide-react";
import { previewLimit } from "@/features/create-post/studio";
import styles from "./public-preview.module.css";

type Props = { value: string; onChange: (value: string) => void; disabled: boolean };

export function PublicPreviewField({ value, onChange, disabled }: Props) {
  const [expanded, setExpanded] = useState(Boolean(value));
  const id = useId();
  if (!expanded) {
    return (
      <button type="button" className={styles.add} disabled={disabled} onClick={() => setExpanded(true)}>
        <Plus size={17} aria-hidden /> Add public preview
      </button>
    );
  }
  return (
    <div className={styles.field}>
      <div className={styles.heading}>
        <label htmlFor={id}><Globe size={15} aria-hidden /> Public preview</label>
        <span>{value.length} / {previewLimit}</span>
      </div>
      <p id={id + "-notice"}>Everyone can read this line, even when your post is locked or they’re signed out.</p>
      <input
        type="text" id={id} aria-describedby={id + "-notice"}
        value={value} maxLength={previewLimit} autoComplete="off" disabled={disabled}
        placeholder="Write a public introduction…"
        onChange={event => onChange(event.target.value.replace(/[\p{Cc}\u2028\u2029]/gu, " "))}
        onKeyDown={event => {
          // A mobile keyboard's Done action must never submit a post.
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            event.currentTarget.blur();
          }
        }}
      />
      <button type="button" className={styles.remove} disabled={disabled}
        onClick={() => { onChange(""); setExpanded(false); }}>
        Remove preview
      </button>
    </div>
  );
}
