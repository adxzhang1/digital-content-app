import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, Check, ChevronDown, Copy, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useAuth } from "@/features/auth/auth-provider";
import { actions, rationales } from "@/features/moderation/labels";
import { appealPath, offerAppeal } from "@/features/support/appeal-notice";
import type { ModerationEvent } from "./activity-api";
import styles from "./activity.module.css";
import notice from "./moderation-notice.module.css";

const outcome = {
  "hide-post": "We hid your post from feeds, profiles and shared links.",
  "remove-comment": "We permanently removed your comment from the post.",
  "clear-preview": "We removed the public preview text. Your post and its audience stayed the same.",
  "restore-post": "We restored your post for its original audience. No action needed.",
} satisfies Record<ModerationEvent["action"], string>;

export function ModerationNotice({ event, time }: { event: ModerationEvent; time: string }) {
  const { session } = useAuth();
  const client = useQueryClient();
  const details = useRef<HTMLDetailsElement>(null);
  const [copy, setCopy] = useState<"idle" | "copied" | "manual">("idle");
  const restored = event.action === "restore-post";

  async function copyReference() {
    try {
      await navigator.clipboard.writeText(event.caseId);
      setCopy("copied");
    } catch {
      if (details.current) details.current.open = true;
      setCopy("manual");
    }
  }

  return (
    <article className={notice.card}>
      <header className={notice.header}>
        <ShieldCheck size={19} aria-hidden />
        Orbit moderation
        <span className={notice.when}>
          {!event.read && <span role="img" aria-label="Unread" className={styles.unread} />}
          <time dateTime={event.createdAt} title={new Date(event.createdAt).toLocaleString()}>{time}</time>
        </span>
      </header>
      <div className={notice.heading}>
        <h3>{actions[event.action].past}</h3>
        <span className={notice.reason}>{rationales[event.rationale]}</span>
      </div>
      <p>
        {outcome[event.action]}
        {!restored && " You can insert the case ID when you write your appeal."}
      </p>
      <details ref={details} className={notice.details}>
        <summary>Case details <ChevronDown size={16} aria-hidden /></summary>
        <dl>
          <dt>Case ID</dt><dd>{event.caseId}</dd>
          <dt>Post ID</dt><dd>{event.postId}</dd>
          {event.commentId && <><dt>Comment ID</dt><dd>{event.commentId}</dd></>}
          {event.sourceCaseId && <><dt>Original case ID</dt><dd>{event.sourceCaseId}</dd></>}
        </dl>
      </details>
      {!restored && (
        <>
          <div className={notice.actions}>
            <button type="button" onClick={copyReference}>
              {copy === "copied" ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}
              <span aria-live="polite">{copy === "copied" ? "Case ID copied" : "Copy case ID"}</span>
            </button>
            <Link prefetch={false} href={appealPath} onNavigate={() => {
              if (session.status === "ready") {
                offerAppeal(client, session.firebaseUser, session.account.userId, event.caseId);
              }
            }}>
              Appeal decision <ArrowUpRight size={16} aria-hidden />
            </Link>
          </div>
          {copy === "manual" && <p role="status">Couldn’t copy automatically. Select the case ID above and copy it manually.</p>}
        </>
      )}
    </article>
  );
}
