import { useLayoutEffect, useRef, useState } from "react";
import type { User } from "firebase/auth";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, FilePlus2, RefreshCw, Send } from "lucide-react";
import Link from "next/link";
import { KeyboardGuide } from "@/app/keyboard-guide";
import { appealPath, useAppealNotice } from "./appeal-notice";
import { discardQuestion, useDraftGuard } from "./use-draft-guard";
import {
  ownsSupportSession, SupportAccessError, supportKey, topics, updateCase,
  type Category, type Submission, type SupportCase,
} from "./support-api";
import styles from "./support.module.css";

const labels = { OPEN: "Open", REPLIED: "Reply received", CLOSED: "Closed", WITHDRAWN: "Withdrawn" };
const maxMessageLength = 1200;

export function Status({ status }: { status: SupportCase["status"] }) {
  return <span className={styles.badge} data-status={status}>{labels[status]}</span>;
}

const guidance = {
  ACCOUNT: "Describe the account issue and what happened when you tried to fix it.",
  BILLING: <>For payment details or cancellations, open <Link href="/me/subscriptions/">Memberships</Link>.
    Sending a message won’t change your billing.</>,
  SAFETY: "Tell us what happened. Include a post link or username if it helps us find the issue.",
  APPEAL: "Tell us why we should review the decision. Paste your case ID from Activity → Notices. If you can’t find it, include the approximate date, what changed and a post link if available.",
  CLOSURE: <>Sending this request won’t close your account, delete data or cancel payments.
    {" "}<Link href="/me/subscriptions/">Manage memberships</Link> separately.</>,
};

type Props = {
  category: Category;
  item?: SupportCase;
  user: User;
  userId: string;
  refreshing: boolean;
  onRefresh: () => Promise<SupportCase[] | undefined>;
  onDenied: () => void;
  onBack: () => void;
};

export function Conversation({ category, item, user, userId, refreshing, onRefresh, onDenied, onBack }: Props) {
  const client = useQueryClient();
  const caseId = useAppealNotice(user, userId, category, item);
  const field = useRef<HTMLTextAreaElement>(null);
  const [body, setBody] = useState("");
  const reference = caseId && !body.toLowerCase().includes(caseId) ? "Case ID " + caseId + "\n" : "";
  const tooLong = reference.length + body.length > maxMessageLength;
  const [confirmed, setConfirmed] = useState(false);
  const [addingTo, setAddingTo] = useState<string>();
  const [withdrawal, setWithdrawal] = useState<string>();
  const previous = useRef<Submission | null>(null);
  const notice = useRef<HTMLParagraphElement>(null);
  const action = useMutation({
    mutationFn: (change: Parameters<typeof updateCase>[1]) => updateCase(user, change),
    gcTime: 0,
    retry: false,
    networkMode: "always",
    onError: error => { if (error instanceof SupportAccessError) onDenied(); },
    onSuccess: updated => {
      if (!ownsSupportSession(user)) return;
      // Update only an existing inbox. A sign-out may already have removed it.
      client.setQueriesData<SupportCase[]>({ queryKey: supportKey(userId), exact: true },
        existing => existing && [updated, ...existing.filter(entry => entry.category !== category)]);
      previous.current = null;
      setBody("");
      setAddingTo(undefined);
      setConfirmed(false);
      setWithdrawal(undefined);
    },
  });
  // Window focus can start a read between touchend and click on mobile.
  // Keep local navigation and editing available until a write starts.
  const writing = action.isPending;
  const busy = writing || refreshing;
  const followUp = item?.status === "REPLIED";
  const active = item?.status === "OPEN" || followUp;
  const canUpdate = item?.status === "OPEN" && item.canAddDetails === true &&
    (category === "SAFETY" || category === "APPEAL");
  const adding = canUpdate && item.id === addingTo;
  const confirmingWithdrawal = !!item && withdrawal === item.revision;
  const message = body.trim();
  const canSend = !!message && !busy && (category !== "CLOSURE" || confirmed);
  useDraftGuard(user, !!message, writing);
  useLayoutEffect(() => {
    notice.current?.scrollIntoView({ block: "nearest" });
  }, [action.status]);

  function send() {
    if (!canSend || (item?.status === "OPEN" && !adding)) return;
    // A dropped response may hide a successful send. Retry the same message
    // on the same revision with the same idempotency key, only on user action.
    if (previous.current?.message !== message || previous.current.revision !== item?.revision) {
      previous.current = { category, message, requestId: crypto.randomUUID(), revision: item?.revision };
    }
    action.mutate(previous.current);
  }

  async function refresh() {
    setWithdrawal(undefined);
    setConfirmed(false);
    action.reset();
    const updated = (await onRefresh())?.find(entry => entry.category === category);
    // If a response was lost but the message arrived, don't offer to send it
    // again as a follow-up. Keep any edits made since the failed attempt.
    const attempted = previous.current;
    const latest = updated?.messages.findLast(entry => entry.author === "YOU");
    if (attempted && updated && updated.revision !== attempted.revision &&
        (updated.id !== item?.id || updated.messages.length > item.messages.length) &&
        latest?.body === attempted.message && attempted.message === message) {
      previous.current = null;
      // Text and case IDs can still change while the read is in flight.
      setBody(current => current.trim() === attempted.message ? "" : current);
      setAddingTo(undefined);
    }
  }

  return (
    <>
      <div className={styles.toolbar}>
        <button type="button" className={styles.back} disabled={writing} onClick={() => {
          if (!message || window.confirm(discardQuestion)) onBack();
        }}>
          <ArrowLeft size={16} aria-hidden /> All requests
        </button>
        <button type="button" className={styles.refresh} aria-label="Refresh requests"
          disabled={busy} onClick={refresh}><RefreshCw aria-hidden size={17} /></button>
      </div>
      <h2>{topics[category]}</h2>
      {item && <Thread item={item} />}
      {action.isSuccess && (
        <p role="status" ref={notice}>
          {item?.status === "WITHDRAWN" ? "Request withdrawn. Messages cleared." : "Message sent for manual review."}
        </p>
      )}
      {item?.status === "OPEN" && (
        <p>Check back here for a reply from Orbit support. {canUpdate
          ? "You can add another " + (category === "APPEAL" ? "case" : "incident") + " to this request. Wait a minute between messages."
          : "Wait for a reply before sending another message."}</p>
      )}
      {category === "CLOSURE" && active && <p id="support-guidance">{guidance.CLOSURE}</p>}
      {confirmingWithdrawal ? (
        <section className={styles.withdraw} aria-label="Confirm withdrawal">
          <h3>Withdraw this request?</h3>
          <p>This clears the conversation, including any replies and unsent text. You can’t undo it.</p>
          <div className={styles.actions}>
            <button type="button" className={styles.secondary} disabled={writing}
              onClick={() => setWithdrawal(undefined)}>Keep request</button>
            <button type="button" className={styles.danger} disabled={busy}
              onClick={() => action.mutate({ category, revision: item.revision })}>
              Confirm withdrawal
            </button>
          </div>
        </section>
      ) : (
        <>
          {canUpdate && !adding && (
            <button type="button" className={styles.secondary} disabled={writing} onClick={() => {
              action.reset();
              setAddingTo(item.id);
            }}>{category === "APPEAL" ? "Add another case" : "Add an incident"}</button>
          )}
          {(item?.status !== "OPEN" || adding) && (
            <div className={styles.write}>
              <KeyboardGuide />
              {!!item && !active && (
                <p className={styles.warning}>
                  Sending a new request will replace the previous {item.status === "CLOSED" ? "conversation" : "withdrawn request"}.
                </p>
              )}
              {(!followUp || category !== "CLOSURE") && (
                <p id="support-guidance">{caseId
                  ? "Tell us why we should review the decision. Include the case ID from your notice."
                  : guidance[category]}</p>
              )}
              {reference && (
                <>
                  <button type="button" className={styles.secondary} disabled={writing || tooLong}
                    onClick={() => {
                      if (!ownsSupportSession(user) || location.pathname + location.search !== appealPath) return;
                      setBody(reference + body);
                      field.current?.focus();
                    }}>
                    <FilePlus2 size={16} aria-hidden /> Insert case ID
                  </button>
                  {tooLong && <p>Shorten your message to leave room for the case ID.</p>}
                </>
              )}
              <label htmlFor="support-message">
                {adding ? "Additional details" : followUp ? "Your follow-up" : "Your message"}
                <span>{body.length} / 1,200</span>
              </label>
              <textarea
                id="support-message" ref={field} aria-describedby="support-guidance support-privacy"
                value={body} maxLength={maxMessageLength}
                autoComplete="off" rows={5} disabled={writing}
                onChange={event => setBody(event.target.value)}
              />
              <p id="support-privacy">Never include passwords, sign-in codes, card numbers or bank details.
                Requests expire 90 days after the last update.</p>
              {category === "CLOSURE" && (
                <label className={styles.confirm}>
                  <input type="checkbox" checked={confirmed} disabled={busy}
                    onChange={event => setConfirmed(event.target.checked)} />
                  I’m asking Orbit to review my account closure request.
                </label>
              )}
              <button type="button" className={styles.primary} disabled={!canSend} onClick={send}>
                <Send size={16} aria-hidden />
                {writing ? "Sending…" : adding ? "Send update" : followUp ? "Send follow-up" :
                  category === "CLOSURE" ? "Request a review" : "Send request"}
              </button>
            </div>
          )}
          {active && (
            <button type="button" className={styles.withdrawLink} disabled={busy}
              onClick={() => { action.reset(); setWithdrawal(item.revision); }}>
              Withdraw request
            </button>
          )}
        </>
      )}
      {action.error && (
        <p role="alert" ref={notice}>{action.error instanceof TypeError || action.error instanceof SyntaxError || action.error.name === "TimeoutError"
          ? "Couldn’t confirm the change. Refresh to check the request or retry."
          : action.error.message}</p>
      )}
    </>
  );
}

function Thread({ item }: { item: SupportCase }) {
  const thread = useRef<HTMLOListElement>(null);
  useLayoutEffect(() => {
    if (thread.current) thread.current.scrollTop = thread.current.scrollHeight;
  }, [item.revision]);

  return (
    <>
      <div className={styles.info}>
        <Status status={item.status} />
        <span>Expires {new Date(item.expiresAt * 1000).toLocaleDateString(undefined, { dateStyle: "medium" })}</span>
      </div>
      {item.messages.length > 0 && (
        <ol className={styles.thread} aria-label="Messages" ref={thread} tabIndex={0}>
          {item.messages.map(({ author, body, createdAt }, index) => (
            <li key={index}>
              <div>
                <strong>{author === "YOU" ? "You" : "Orbit support"}</strong>
                <time dateTime={createdAt}>{new Date(createdAt).toLocaleString(undefined, {
                  dateStyle: "medium", timeStyle: "short",
                })}</time>
              </div>
              <p>{body}</p>
            </li>
          ))}
        </ol>
      )}
    </>
  );
}
