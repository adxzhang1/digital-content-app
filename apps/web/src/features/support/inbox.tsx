"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { User } from "firebase/auth";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, ChevronRight, LockKeyhole, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { isAuthSessionLoading, useAuth } from "@/features/auth/auth-provider";
import { signInLink } from "@/features/auth/flow";
import type { AppAccount } from "@/features/auth/account-api";
import { signOutCurrentUser } from "@/lib/auth-client";
import {
  getCases, isCategory, ownsSupportSession, SupportAccessError, supportKey, topics, type Category,
} from "./support-api";
import { Conversation, Status } from "./conversation";
import styles from "./support.module.css";

export function SupportInbox() {
  const { session } = useAuth();
  const param = useSearchParams().get("category");
  const initial = isCategory(param) ? param : undefined;
  if (isAuthSessionLoading(session)) return <p role="status">Checking your account…</p>;
  if (session.status === "ready") {
    return (
      <PrivateRequests key={session.account.userId} selected={initial}
        user={session.firebaseUser} account={session.account} />
    );
  }
  return (
    <section className={styles.card} aria-label="Private support">
      <span className={styles.label}><LockKeyhole aria-hidden size={15} /> Private requests</span>
      <h2>{initial ? topics[initial] : "Ask Orbit for help"}</h2>
      <p>Sign in to send a private request for manual review. Return here to read replies from Orbit support.</p>
      {initial === "CLOSURE" && <ClosureNotice />}
      {session.status === "error" && <p role="alert">{session.message}</p>}
      <Link className={styles.primary} href={signInLink(initial ? "/help/?category=" + initial : "/help/")}>
        {session.status === "unauthenticated" ? "Sign in for support" : "Continue to account"}
        <ArrowRight size={16} aria-hidden />
      </Link>
    </section>
  );
}

function ClosureNotice() {
  return (
    <p>Sending a request won’t close your account, delete data or cancel memberships.
      {" "}<Link href="/me/subscriptions/">Manage memberships</Link> separately.</p>
  );
}

type InboxProps = { user: User; account: AppAccount; selected?: Category };

function PrivateRequests(props: InboxProps) {
  const client = useQueryClient();
  const router = useRouter();
  const [locked, setLocked] = useState(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  function lock() {
    // Drop the mounted editor (including unsent text) and all cached messages.
    // A delayed failure must never clear a newer session's inbox.
    if (!ownsSupportSession(props.user)) return;
    setLocked(true);
    client.removeQueries({ queryKey: supportKey(props.account.userId), exact: true });
  }

  async function signInAgain() {
    if (!ownsSupportSession(props.user)) return;
    setPending(true);
    try {
      await signOutCurrentUser();
      router.replace(signInLink(props.selected ? "/help/?category=" + props.selected : "/help/"));
    } catch {
      setFailed(true);
      setPending(false);
    }
  }

  if (!locked) return <Inbox {...props} onDenied={lock} />;
  return (
    <section className={styles.card} aria-label="Private support">
      <h2>Sign in again</h2>
      <p role="alert">We couldn’t verify access to your requests. Sign out and sign back in to continue.</p>
      <button type="button" className={styles.primary} onClick={signInAgain} disabled={pending}>
        {pending ? "Signing out…" : "Sign out and sign in again"}
      </button>
      {failed && <p role="alert">Couldn’t sign out. Check your connection and try again.</p>}
    </section>
  );
}

function Inbox({ user, account, selected, onDenied }: InboxProps & { onDenied: () => void }) {
  const router = useRouter();
  const panel = useRef<HTMLElement>(null);
  const previous = useRef(selected);
  const requests = useQuery({
    queryKey: supportKey(account.userId),
    queryFn: async ({ signal }) => {
      try {
        return await getCases(user, signal);
      } catch (error) {
        if (error instanceof SupportAccessError && !signal.aborted) onDenied();
        throw error;
      }
    },
    gcTime: 0,
    networkMode: "always",
    staleTime: 0,
    refetchOnWindowFocus: "always",
    refetchOnMount: "always",
    retry: false,
  });

  // TanStack observes visibility changes. Also cover switching windows
  // without hiding the tab and restoring a page from the browser's history.
  const { refetch } = requests;
  useEffect(() => {
    const check = () => void refetch({ cancelRefetch: false });
    const restore = (event: PageTransitionEvent) => { if (event.persisted) check(); };
    window.addEventListener("focus", check);
    window.addEventListener("pageshow", restore);
    return () => {
      window.removeEventListener("focus", check);
      window.removeEventListener("pageshow", restore);
    };
  }, [refetch]);

  useLayoutEffect(() => {
    if (previous.current === selected) return;
    previous.current = selected;
    panel.current?.focus({ preventScroll: true });
    if ((panel.current?.getBoundingClientRect().top ?? 0) < 80) {
      panel.current?.scrollIntoView({ block: "start" });
    }
  }, [selected]);

  function open(category?: Category) {
    router.replace(category ? "/help/?category=" + category : "/help/", { scroll: false });
  }

  const cases = requests.data;
  const available = (Object.keys(topics) as Category[])
    .filter(topic => !cases?.some(item => item.category === topic));
  const refresh = (
    <button type="button" className={styles.refresh} aria-label="Refresh requests"
      disabled={requests.isFetching} onClick={() => void requests.refetch()}>
      <RefreshCw aria-hidden size={17} />
    </button>
  );

  return (
    <section className={styles.card} aria-label="Private requests" tabIndex={-1} ref={panel}>
      <div className={styles.toolbar}>
        <span className={styles.label}><LockKeyhole aria-hidden size={15} /> Private · @{account.username}</span>
        {cases && !selected && refresh}
      </div>
      {requests.isError && (
        <p role="alert">
          {cases ? "Couldn’t refresh. Your requests may be out of date." : "Couldn’t load your requests."}
        </p>
      )}
      {!cases ? (
        requests.isError
          ? <button className={styles.secondary} onClick={() => void requests.refetch()}>Try again</button>
          : <p role="status">Loading requests…</p>
      ) : selected ? (
        <Conversation
          key={selected}
          category={selected}
          item={cases.find(item => item.category === selected)}
          user={user}
          userId={account.userId}
          refreshing={requests.isFetching}
          onRefresh={async () => (await requests.refetch()).data}
          onDenied={onDenied}
          onBack={() => open()}
        />
      ) : (
        <>
          <h2>Your requests</h2>
          <p>
            {cases.length ? "Choose a request to read it or check for a reply." :
              "Choose a topic to send a request for manual review. Check back here for replies."}
          </p>
          {cases.length > 0 && (
            <ul className={styles.list} aria-label="Recent requests">
              {cases.map(item => (
                <li key={item.id}>
                  <button type="button" onClick={() => open(item.category)}>
                    <span>{topics[item.category]}
                      <small>{new Date(item.updatedAt).toLocaleDateString(undefined, { dateStyle: "medium" })}</small>
                    </span>
                    <Status status={item.status} />
                    <ChevronRight aria-hidden size={17} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {available.length > 0 && (
            <>
              {cases.length > 0 && <h3>Other topics</h3>}
              <ul className={styles.list} aria-label="New request">
                {available.map(category => (
                  <li key={category}>
                    <button type="button" onClick={() => open(category)}>
                      <span>{topics[category]}</span><ChevronRight aria-hidden size={17} />
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </section>
  );
}
