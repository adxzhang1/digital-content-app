"use client";

import { useLayoutEffect, useRef } from "react";
import type { User } from "firebase/auth";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, ChevronRight, LockKeyhole, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { isAuthSessionLoading, useAuth } from "@/features/auth/auth-provider";
import { signInLink } from "@/features/auth/flow";
import type { AppAccount } from "@/features/auth/account-api";
import { getCases, isCategory, supportKey, topics, type Category } from "./support-api";
import { Conversation, Status } from "./conversation";
import styles from "./support.module.css";

export function SupportInbox() {
  const { session } = useAuth();
  const param = useSearchParams().get("category");
  const initial = isCategory(param) ? param : undefined;
  if (isAuthSessionLoading(session)) return <p role="status">Checking your account…</p>;
  if (session.status === "ready") {
    return (
      <Inbox key={session.account.userId} selected={initial}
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

function Inbox({ user, account, selected }: { user: User; account: AppAccount; selected?: Category }) {
  const router = useRouter();
  const panel = useRef<HTMLElement>(null);
  const previous = useRef(selected);
  const requests = useQuery({
    queryKey: supportKey(account.userId),
    queryFn: ({ signal }) => getCases(user, signal),
    gcTime: 0,
    networkMode: "always",
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    retry: false,
  });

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
