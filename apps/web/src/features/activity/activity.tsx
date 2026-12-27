"use client";

import { useState } from "react";
import type { User } from "firebase/auth";
import {
  ArrowRight, ArrowUpRight, CheckCheck, ChevronRight, Heart, LoaderCircle, MessageCircle,
  Plus, RefreshCw, UserRoundPlus,
} from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CopyLink } from "@/app/copy-link";
import { isAuthSessionLoading, useAuth } from "@/features/auth/auth-provider";
import { signInLink } from "@/features/auth/flow";
import type { AppAccount } from "@/features/auth/account-api";
import community from "@/features/community/page.module.css";
import { signOutCurrentUser } from "@/lib/auth-client";
import { firebaseAuth } from "@/lib/firebase";
import type { ActivityEvent, SocialEvent } from "./activity-api";
import { Letter } from "./letter";
import { ModerationNotice } from "./moderation-notice";
import { useActivity } from "./use-activity";
import styles from "./activity.module.css";

const eventTypes = {
  FOLLOW: { icon: UserRoundPlus, description: "started following you" },
  LIKE: { icon: Heart, description: "liked your post" },
  COMMENT: { icon: MessageCircle, description: "commented on your post" },
};

const filters = {
  ALL: "All",
  UNREAD: "Unread",
  MODERATION: "Notices",
  FOLLOW: "Follows",
  LIKE: "Likes",
  COMMENT: "Comments",
} as const;
type Filter = keyof typeof filters;

const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const monthDay = new Intl.DateTimeFormat("en", { month: "long", day: "numeric" });
const fullDay = new Intl.DateTimeFormat("en", { month: "long", day: "numeric", year: "numeric" });

function groupByDay(events: ActivityEvent[]) {
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const days = new Map<string, ActivityEvent[]>();
  for (const event of events) {
    const date = new Date(event.createdAt);
    const label = date.toDateString() === today.toDateString() ? "Today"
      : date.toDateString() === yesterday.toDateString() ? "Yesterday"
      : (date.getFullYear() === today.getFullYear() ? monthDay : fullDay).format(date);
    const group = days.get(label);
    if (group) group.push(event);
    else days.set(label, [event]);
  }
  return days;
}

function Portrait({ event }: { event: SocialEvent }) {
  const [failed, setFailed] = useState(false);
  const { actor, kind } = event;
  const Icon = eventTypes[kind].icon;
  return (
    <span className={styles.portrait} aria-hidden>
      {actor.image?.url && !failed
        ? <Image src={actor.image.url} alt="" width={50} height={50} unoptimized onError={() => setFailed(true)} />
        : Array.from(actor.displayName || actor.username)[0]?.toUpperCase()}
      <span className={styles.badge} data-kind={kind}>
        <Icon size={13} strokeWidth={2.5} fill={kind === "LIKE" ? "currentColor" : "none"} />
      </span>
    </span>
  );
}

function ActivityRow({ event, owner }: { event: ActivityEvent; owner: string }) {
  if (event.kind === "MODERATION") {
    return (
      <li className={styles.row}>
        <ModerationNotice event={event} time={clock.format(new Date(event.createdAt))} />
      </li>
    );
  }
  const { actor, createdAt, kind, postId, read } = event;
  const timestamp = new Date(createdAt);
  const post = kind !== "FOLLOW" && postId;
  return (
    <li className={styles.row}>
      <a className={styles.person} href={`/profiles/${encodeURIComponent(actor.username)}/`}>
        <Portrait key={actor.image?.url} event={event} />
        <span className={styles.details}>
          <span><strong>{actor.displayName || actor.username}</strong> {eventTypes[kind].description}</span>
          <span className={styles.byline}>
            {!read && <span role="img" aria-label="Unread" className={styles.unread} />}
            <span>@{actor.username}</span>
            <time dateTime={createdAt} title={timestamp.toLocaleString()}>
              {clock.format(timestamp)}
            </time>
          </span>
        </span>
        {!post && <ChevronRight size={18} aria-hidden />}
      </a>
      {post && (
        <a
          className={styles.post}
          href={`/profiles/${encodeURIComponent(owner)}/posts/${encodeURIComponent(postId)}/`}
          aria-label={`View post ${kind === "COMMENT" ? "commented on" : "liked"} by @${actor.username}`}
        >
          View post <ArrowUpRight size={15} aria-hidden />
        </a>
      )}
    </li>
  );
}

function Loading() {
  return (
    <div className={styles.loading} role="status">
      <LoaderCircle className={styles.spin} size={20} aria-hidden /> Loading activity…
    </div>
  );
}

function Empty({ username }: { username?: string }) {
  const { session } = useAuth();
  return (
    <section className={community.invitation}>
      <Letter />
      <div>
        <h2>{username ? "No activity yet" : "See who’s following your work"}</h2>
        <p>{username
          ? "Share your profile or publish a post. New followers, likes and comments will appear here."
          : "Sign in to see new followers, likes and comments on your posts."}</p>
        <div className={community.actions}>
          {username ? (
            <>
              <Link href="/me/?create=1"><Plus size={18} aria-hidden /> Create post</Link>
              <CopyLink label="Copy profile link" path={`/profiles/${encodeURIComponent(username)}/`} />
            </>
          ) : (
            <Link href={signInLink("/activity/")}>
              {session.status === "unauthenticated" ? "Sign in" : "Continue to account"}
              <ArrowRight size={17} aria-hidden />
            </Link>
          )}
        </div>
      </div>
    </section>
  );
}

function AccessLost({ user }: { user: User }) {
  const router = useRouter();
  const [state, setState] = useState<"idle" | "pending" | "failed">("idle");
  async function signInAgain() {
    if (firebaseAuth.currentUser !== user) return;
    setState("pending");
    try {
      await signOutCurrentUser();
      router.replace(signInLink("/activity/"));
    } catch {
      setState("failed");
    }
  }
  return (
    <>
      <h1>Activity</h1>
      <div role="alert" className={styles.error}>
        <p>{state === "failed" ? "Couldn’t sign out. Check your connection and try again."
          : "We couldn’t verify access to your activity. Sign in again to continue."}</p>
        <button type="button" onClick={signInAgain} disabled={state === "pending"}>
          {state === "pending" ? "Signing out…" : "Sign out and sign in again"}
        </button>
      </div>
    </>
  );
}

function Inbox({ account, user }: { account: AppAccount; user: User }) {
  const [filter, setFilter] = useState<Filter>("ALL");
  const { query, mark, refresh, locked } = useActivity(account.userId, user);
  if (locked) return <AccessLost user={user} />;
  const events = query.data?.pages.flatMap(page => page.events) ?? [];
  const unread = events.some(event => !event.read);
  const visible = events.filter(event =>
    filter === "ALL" || (filter === "UNREAD" ? !event.read : event.kind === filter));
  const groups = groupByDay(visible);
  const busy = query.isFetching || mark.isPending;
  const hasActivity = events.length > 0 || query.hasNextPage;

  return (
    <>
      <header className={styles.header}>
        <h1>Activity</h1>
        {unread && (
          <button
            type="button"
            className={styles.mark}
            disabled={busy}
            onClick={() => mark.mutate(events[0].id)}
          >
            <CheckCheck size={18} aria-hidden />
            {mark.isPending ? "Updating…" : "Mark all as read"}
          </button>
        )}
        <button
          type="button"
          className={styles.refresh}
          onClick={refresh}
          aria-label="Refresh activity"
          title="Refresh activity"
          disabled={busy}
        >
          <RefreshCw size={18} className={query.isRefetching ? styles.spin : undefined} aria-hidden />
        </button>
      </header>
      {query.isPending ? <Loading /> : hasActivity ? (
        <div className={styles.filters} role="group" aria-label="Filter activity">
          {(Object.keys(filters) as Filter[]).map(key => (
            <button
              type="button"
              key={key}
              aria-pressed={filter === key}
              onClick={() => setFilter(key)}
            >
              {filters[key]}
              {key === "UNREAD" && unread && <span className={styles.unread} aria-hidden />}
            </button>
          ))}
        </div>
      ) : !query.isError && <Empty username={account.username} />}
      {mark.isError && <p role="alert" className={styles.error}>{mark.error.message}</p>}
      {mark.isSuccess && <p role="status" className={styles.success}><CheckCheck size={18} aria-hidden /> Activity marked as read.</p>}
      {Array.from(groups, ([day, rows]) => (
        <section key={day} className={styles.day} aria-label={day}>
          <h2>{day}</h2>
          <ul>
            {rows.map(event => <ActivityRow key={event.id} event={event} owner={account.username} />)}
          </ul>
        </section>
      ))}
      {hasActivity && !visible.length && !query.isError && (
        <p className={styles.noMatch} role="status">
          {query.hasNextPage ? "No matches in recent activity. Check older activity below."
            : filter === "UNREAD" ? "You’re all caught up."
              : "No " + filters[filter].toLowerCase() + " yet."}
        </p>
      )}
      {query.isError ? (
        <div className={styles.error} role="alert">
          {query.isFetchNextPageError ? "Couldn’t load older activity." : "Couldn’t load activity."}
          <button
            type="button"
            disabled={busy}
            onClick={() => query.isFetchNextPageError ? void query.fetchNextPage() : refresh()}
          >
            Try again
          </button>
        </div>
      ) : query.hasNextPage ? (
        <button
          className={styles.more}
          type="button"
          disabled={busy}
          onClick={() => void query.fetchNextPage()}
        >
          {query.isFetchingNextPage ? "Loading…" : "Load older activity"}
        </button>
      ) : visible.length > 0 && (
        <p className={styles.retention}>Showing activity from the last 60 days.</p>
      )}
    </>
  );
}

export function Activity() {
  const { session } = useAuth();
  return (
    <main className={community.page}>
      {session.status === "ready" ? (
        <Inbox key={session.account.userId} account={session.account} user={session.firebaseUser} />
      ) : (
        <>
          <h1>Activity</h1>
          {isAuthSessionLoading(session) ? <Loading /> : <Empty />}
        </>
      )}
    </main>
  );
}
