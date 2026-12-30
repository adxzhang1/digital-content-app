import { ArrowLeft, Eye, RotateCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Modal } from "@/ui/modal";
import type { View } from "./api";
import { actions, formatDate, rationales, reasonNames, targetNames } from "./labels";
import { ReviewMedia } from "./review-media";
import type { Action, Rationale, Review } from "@digital-content/core/moderation";
import styles from "./moderation.module.css";

const audiences = {
  PUBLIC: "Public", SIGNED_IN: "Signed-in viewers", FOLLOWERS: "Followers", MEMBERS: "Members",
};
type Confirm = (action: Action, rationale: Rationale) => void;

function buttonStyle(action: Action) {
  if (action === "resolve") return styles.secondary;
  return action === "restore-post" ? styles.primary : styles.danger;
}

function DecisionDialog({ action, cancel, confirm, saving }: {
  action: Action; cancel: () => void; confirm: Confirm; saving: boolean;
}) {
  const [reason, setReason] = useState<Rationale | "">("");
  const choices: Rationale[] = action === "resolve" ? ["no-violation", "duplicate", "unavailable"]
    : action === "restore-post" ? ["appeal", "mistake"] : Object.keys(reasonNames) as Rationale[];
  return (
    <Modal title={actions[action].name + "?"} onClose={() => { if (!saving) cancel(); }}>
      <form className={styles.form} onSubmit={e => {
        e.preventDefault();
        if (reason && !saving) confirm(action, reason);
      }}>
        <p>{actions[action].description}</p>
        <label>Reason for decision
          <select required value={reason} disabled={saving}
            onChange={e => setReason(e.currentTarget.value as Rationale | "")}>
            <option value="" disabled>Select a reason</option>
            {choices.map(key => <option key={key} value={key}>{rationales[key]}</option>)}
          </select>
        </label>
        <div className={styles.actions}>
          <button type="button" className={styles.secondary} disabled={saving} onClick={cancel}>Cancel</button>
          <button type="submit" className={buttonStyle(action)} disabled={saving || !reason}>
            {saving ? "Saving…" : actions[action].confirm}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function Content({ review, showMedia }: { review: Review; showMedia: () => void }) {
  const { status, comment, target, caption, publicPreview, canShowMedia, media } = review;
  if (status === "MISSING" || status === "DELETED" || (target === "preview" && !publicPreview)) {
    return <p className={styles.note}>This content is no longer available for review.</p>;
  }
  if (target === "comment") return <blockquote dir="auto">{comment}</blockquote>;
  return (
    <>
      {review.legacy && <p className={styles.note}>This older report doesn’t specify what the viewer saw. Only the public preview can be reviewed here.</p>}
      {publicPreview && <section><h3>Public preview</h3><blockquote dir="auto">{publicPreview}</blockquote></section>}
      {target === "post" && !review.legacy && (
        <>
          {caption && <section><h3>Caption</h3><blockquote dir="auto">{caption}</blockquote></section>}
          {canShowMedia && (
            <div className={styles.media}>
              {media && <ReviewMedia items={media} />}
              <button type="button" className={styles.secondary} onClick={showMedia}>
                {media ? <RotateCw size={17} aria-hidden /> : <Eye size={17} aria-hidden />}
                {media ? "Reload media" : "Show media"}
              </button>
              {!media && <p>Reported media may be sensitive.</p>}
            </div>
          )}
        </>
      )}
    </>
  );
}

export function ReviewPanel({ review, view, close, showMedia, saving, confirm }: {
  review?: Review; view: View; close: () => void; showMedia: () => void; saving: boolean; confirm: Confirm;
}) {
  const [action, setAction] = useState<Action>();
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    panel.current?.focus({ preventScroll: true });
    panel.current?.scrollIntoView({ block: "nearest" });
  }, []);
  return (
    <section className={styles.panel} aria-label="Review details" tabIndex={-1} ref={panel}>
      <button type="button" className={styles.back} onClick={close}>
        <ArrowLeft size={17} aria-hidden /> Back to {view}
      </button>
      {!review ? <p className={styles.loading} role="status">Loading review…</p> : (
        <>
          <div className={styles.summary}>
            <div className={styles.kicker}>{review.status === "HIDDEN" ? "Hidden post" : targetNames[review.target]} · {reasonNames[review.reason]}</div>
            <h2>{review.author ? "@" + review.author : "Reported " + review.target}</h2>
            <p>Reported <time dateTime={review.reportedAt}>{formatDate(review.reportedAt)}</time>
              {review.visibility && " · " + audiences[review.visibility]}</p>
          </div>
          <Content review={review} showMedia={showMedia} />
          <div className={styles.actions}>
            {review.actions.map(key => (
              <button key={key} className={buttonStyle(key)} type="button" onClick={() => setAction(key)}>
                {actions[key].name}
              </button>
            ))}
          </div>
          {action && <DecisionDialog action={action} confirm={confirm} saving={saving} cancel={() => setAction(undefined)} />}
        </>
      )}
    </section>
  );
}
