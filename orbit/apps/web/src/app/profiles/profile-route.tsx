"use client";

import Link from "next/link";
import { useState, useSyncExternalStore, type ReactNode } from "react";
import { CircleUserRound, LoaderCircle } from "lucide-react";
import { usernamePattern } from "@digital-content/core/profiles";
import styles from "./profile-layout.module.css";

const subscribe = () => () => {};
const ready = () => true;
const pending = () => false;

type Route = { username: string; postId?: string };
type Props = { children: (route: Route) => ReactNode };

// CloudFront serves shared, statically exported shells. The path on the
// browser is the source of truth, not the placeholder params in the HTML.
export function ProfileRoute({ children }: Props) {
  const mounted = useSyncExternalStore(subscribe, ready, pending);
  return mounted ? <BrowserRoute>{children}</BrowserRoute> : <ProfileLoading />;
}

function BrowserRoute({ children }: Props) {
  // Capture just the incoming URL. Scrolling in the viewer also changes the URL.
  const [route] = useState(() => {
    const match = window.location.pathname.match(
      /^\/profiles\/([a-zA-Z0-9-]+)(?:\/posts\/([a-zA-Z0-9_-]{1,100}))?\/?$/,
    );
    const username = match?.[1].toLowerCase();
    if (!username || !usernamePattern.test(username)) return null;
    return { username, postId: match?.[2] };
  });

  return route ? children(route) : <ProfileUnavailable />;
}

export function ProfileLoading() {
  return (
    <div className={styles.status} role="status" aria-label="Loading">
      <LoaderCircle className={styles.loader} aria-hidden />
    </div>
  );
}

export function ProfileUnavailable({ retry }: { retry?: () => void }) {
  return (
    <section className={styles.status}>
      <CircleUserRound aria-hidden size={36} />
      <h1>{retry ? "Couldn’t load this profile" : "Profile unavailable"}</h1>
      {retry ? (
        <button className={styles.pill} type="button" onClick={retry}>Try again</button>
      ) : (
        <Link className={styles.pill} href="/explore/">Explore creators</Link>
      )}
    </section>
  );
}
