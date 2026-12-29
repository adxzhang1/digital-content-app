"use client";

import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowRight, LockKeyhole, RefreshCw, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { isAuthSessionLoading, useAuth } from "@/features/auth/auth-provider";
import { accountQueryKey, type AccountResponse } from "@/features/auth/account-api";
import { signInLink } from "@/features/auth/flow";
import { inspectReport, loadPage, ReviewError, saveDecision, type View } from "./api";
import { actions } from "./labels";
import { CaseFinder, Queue, Filters } from "./queue";
import { ReviewPanel } from "./review-panel";
import type { Action, Decisions, Rationale, ReportFilter, Reports, Review, ReviewSource } from "@digital-content/core/moderation";
import styles from "./moderation.module.css";

export function Workspace() {
  const { session } = useAuth();
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const hide = () => setVisible(false);
    const sync = () => setVisible(!document.hidden);
    sync();
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);
  if (isAuthSessionLoading(session)) return <p role="status">Checking access…</p>;
  if (session.status === "unauthenticated") return (
    <div className={styles.gate}>
      <ShieldCheck aria-hidden size={32} />
      <h2>Reviewer sign-in</h2>
      <p>Sign in with an account that has moderator access.</p>
      <Link href={signInLink("/moderation/")} className={styles.primary}>Sign in <ArrowRight size={17} /></Link>
    </div>
  );
  if (session.status !== "ready" || !session.account.canModerate) return <Restricted />;
  // Drop the entire review, including any media, when leaving the app.
  return visible ? <Desk key={session.firebaseUser.uid} uid={session.firebaseUser.uid} /> : null;
}

function Restricted() {
  return (
    <div className={styles.gate}>
      <LockKeyhole aria-hidden size={30} />
      <h2>Restricted access</h2>
      <p>We couldn’t verify moderator access for this account.</p>
      <Link className={styles.secondary} href="/">Return home</Link>
    </div>
  );
}

type Selection = { source: ReviewSource; review?: Review };
type Notice = { error?: boolean; text: string };
type Page = { view: View; filter: ReportFilter; cursors: string[]; caseId?: string };

function Desk({ uid }: { uid: string }) {
  const client = useQueryClient();
  const [page, setPage] = useState<Page>({ view: "reports", filter: {}, cursors: [] });
  const [data, setData] = useState<Reports | Decisions>();
  const [selection, setSelection] = useState<Selection>();
  const [blocked, setBlocked] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<Notice>();
  const pending = useRef<AbortController | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const previous = useRef<HTMLElement | null>(null);
  const { view, filter, cursors } = page;

  // Every transition invalidates the previous response. A slow media
  // request must never appear under a later report or survive sign-out.
  const start = useCallback(() => {
    pending.current?.abort();
    pending.current = new AbortController();
    return pending.current.signal;
  }, []);

  const fail = useCallback((error: unknown, writing = false) => {
    const status = error instanceof ReviewError ? error.status : 0;
    setSelection(undefined);
    setSaving(false);
    if (status === 401 || status === 403) {
      setData(undefined);
      setBlocked(true);
      client.setQueryData<AccountResponse>(accountQueryKey(uid), old =>
        old?.status === "ready" ? { ...old, user: { ...old.user, canModerate: false } } : old);
      return;
    }
    if (status === 409) {
      setData(undefined);
      setNotice({ error: true, text: "The report changed or expired. Refresh the list to review it again." });
    } else if (writing) {
      setData(undefined);
      setNotice({ error: true, text: "We couldn’t confirm the decision. Check Decisions before trying again." });
    } else {
      setNotice({ error: true, text: status === 429
        ? "Too many requests. Wait a moment, then refresh."
        : "Couldn’t load this review. Check your connection and refresh." });
    }
  }, [client, uid]);

  useEffect(() => {
    const signal = start();
    loadPage(uid, signal, page.view, page.filter, page.cursors.at(-1), page.caseId).then(
      result => { if (!signal.aborted) setData(result); },
      error => { if (!signal.aborted) fail(error); },
    );
    return () => pending.current?.abort();
  }, [uid, page, start, fail]);

  useEffect(() => {
    if (!selection?.review || saving) return;
    // Match the decision reference lifetime. An unattended review must
    // not leave a private caption, comment or player visible indefinitely.
    const expiry = window.setTimeout(() => {
      setSelection(undefined);
      setData(undefined);
      setNotice({ error: true, text: "This review expired. Refresh the list to continue." });
    }, 15 * 60 * 1000);
    return () => window.clearTimeout(expiry);
  }, [selection, saving]);

  function navigate(changes: Partial<Page>, feedback?: Notice) {
    pending.current?.abort();
    setNotice(feedback);
    setSelection(undefined);
    setData(undefined);
    setPage({ view, filter, cursors: [], ...changes });
  }

  async function open(source: ReviewSource, withMedia = false) {
    if (!withMedia) previous.current = document.activeElement as HTMLElement | null;
    const signal = start();
    setSelection({ source });
    setNotice(undefined);
    try {
      const review = await inspectReport(uid, signal, source, withMedia);
      if (!signal.aborted) setSelection({ source, review });
    } catch (error) {
      if (signal.aborted) return;
      if ("caseId" in source && error instanceof ReviewError && error.status === 409) {
        // A post can be deleted or its creator suspended after listing the case.
        setSelection(undefined);
        setData(previous => previous && "decisions" in previous ? {
          ...previous, decisions: previous.decisions.map(item =>
            item.caseId === source.caseId ? { ...item, unavailable: true } : item),
        } : previous);
        setNotice({ error: true, text: "This post is no longer available to restore." });
      } else {
        fail(error);
      }
    }
  }

  function close() {
    pending.current?.abort();
    setSelection(undefined);
    requestAnimationFrame(() => (previous.current ?? list.current)?.focus());
  }

  async function confirm(action: Action, rationale: Rationale) {
    if (!selection?.review || saving) return;
    const signal = start();
    setSaving(true);
    try {
      const decision = await saveDecision(uid, signal, selection.review.reviewToken, action, rationale);
      if (signal.aborted) return;
      setSaving(false);
      navigate({}, { text: actions[decision.action].past + ". Decision recorded." });
      requestAnimationFrame(() => list.current?.focus());
    } catch (error) {
      if (!signal.aborted) fail(error, true);
    }
  }

  if (blocked) return <Restricted />;
  const isOpen = view === "reports";
  return (
    <div className={styles.desk} data-reviewing={!!selection}>
      <div className={styles.toolbar}>
        <div className={styles.tabs} role="group" aria-label="Moderation views">
          <button type="button" aria-pressed={isOpen} onClick={() => navigate({ view: "reports" })}>Open reports</button>
          <button type="button" aria-pressed={!isOpen} onClick={() => navigate({ view: "decisions" })}>Decisions</button>
        </div>
        <button className={styles.icon} type="button" aria-label={"Refresh " + view} onClick={() => navigate({})}>
          <RefreshCw size={18} aria-hidden />
        </button>
      </div>
      {notice && <p className={styles.notice} role={notice.error ? "alert" : "status"}>{notice.text}</p>}
      <div className={styles.columns}>
        <div className={styles.inbox} tabIndex={-1} ref={list} role="region" aria-label={isOpen ? "Reports" : "Decision history"}>
          {isOpen ? <Filters filter={filter} update={value => navigate({ filter: value })} />
            : <CaseFinder key={page.caseId} caseId={page.caseId} find={caseId => navigate({ caseId })} />}
          {data ? (
            <Queue data={data} active={selection?.source} open={open}
              singleCase={!!page.caseId} page={cursors.length + 1}
              clearFilters={isOpen && (filter.target || filter.reason) ? () => {
                navigate({ filter: {} });
                list.current?.focus();
              } : undefined}
              next={() => { if (data.nextCursor) navigate({ cursors: [...cursors, data.nextCursor] }); }}
              previous={() => navigate({ cursors: cursors.slice(0, -1) })}
            />
          ) : notice?.error ? (
            <button className={styles.secondary} onClick={() => navigate({})}>Refresh list</button>
          ) : <p className={styles.loading} role="status">Loading {view}…</p>}
        </div>
        {selection ? (
          <ReviewPanel key={"reportToken" in selection.source ? selection.source.reportToken : selection.source.caseId}
            review={selection.review} close={close} view={view}
            showMedia={() => open(selection.source, true)} saving={saving} confirm={confirm} />
        ) : (
          <div className={styles.placeholder}>
            <ShieldCheck size={34} strokeWidth={1.5} aria-hidden />
            <h2>{isOpen ? "Choose a report" : "Review a decision"}</h2>
            <p>{isOpen
              ? "Only the reported text appears when you open a report. You choose when to load media."
              : "Posts hidden here can be reviewed for restoration. Removed comments and cleared previews are permanent."}</p>
          </div>
        )}
      </div>
    </div>
  );
}
