"use client";

import { useMemo, useRef, useState } from "react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Search, X } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { KeyboardGuide } from "@/app/keyboard-guide";
import { useAuth } from "@/features/auth/auth-provider";
import { avatarInitial } from "@/features/profile/avatar-initial";
import type { Profile } from "@/features/profile/profile-data";
import { ProfileSubscriptionButton } from "./profile-subscription-button";
import { getSubscriptionsPage, subscriptionsQueryKey } from "./subscription-api";
import styles from "./subscription-list.module.css";

function Avatar({ profile }: { profile: Profile }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className={styles.avatar} aria-hidden>
      {profile.image?.url && !failed ? (
        <Image
          alt=""
          src={profile.image.url}
          width={48}
          height={48}
          unoptimized
          onError={() => setFailed(true)}
        />
      ) : avatarInitial(profile.displayName, profile.username)}
    </span>
  );
}

export function SubscriptionList() {
  const [filter, setFilter] = useState("");
  const [feedback, setFeedback] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const keepTyping = useRef(false);
  const { account, firebaseUser } = useAuth();
  const client = useQueryClient();
  const queryKey = [...subscriptionsQueryKey, "pages", account?.userId];
  const query = useInfiniteQuery({
    enabled: Boolean(account),
    queryKey,
    queryFn: ({ pageParam, signal }) => getSubscriptionsPage(firebaseUser, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page, _pages, _cursor, previous) =>
      page.nextCursor && !previous.includes(page.nextCursor) ? page.nextCursor : undefined,
  });
  const following = useMemo(
    () => query.data?.pages.flatMap(page => page.profiles) ?? [],
    [query.data],
  );

  // Removing one creator must not fetch or re-sign every previously read page.
  function removeCreator(profileId: string, username: string) {
    void client.cancelQueries({ queryKey });
    client.setQueryData<typeof query.data>(queryKey, current => current && ({
      ...current,
      pages: current.pages.map(page => ({
        ...page,
        profiles: page.profiles.filter(profile => profile.profileId !== profileId),
      })),
    }));
    setFeedback("Unfollowed @" + username + ".");
  }

  function filterCreators(value: string) {
    setFilter(value);
    if (value) setFeedback("");
  }

  if (query.isPending) {
    return <p className={styles.message} role="status">Loading creators…</p>;
  }

  if (query.isError && !query.data) {
    return (
      <p className={styles.message} role="alert">
        Couldn’t load creators.
        <button onClick={() => void query.refetch()}>Try again</button>
      </p>
    );
  }

  const term = filter.trim().replace(/^@/, "").toLowerCase();
  const profiles = following.filter((profile) =>
    [profile.username, profile.displayName].some((value) =>
      value.toLowerCase().includes(term),
    ),
  );
  return (
    <section className={styles.list} aria-label="Following">
      <KeyboardGuide inline />
      <div className={styles.heading}>
        <h2>Following</h2>
        {(following.length > 0 || query.hasNextPage) && (
          <span>{following.length}{query.hasNextPage && "+"}</span>
        )}
      </div>
      <p className={styles.scope}>
        {following.length ? "Synced across your devices." : "Accounts you follow appear here on all your devices."}
      </p>
      {!following.length && !query.hasNextPage ? (
        <div className={styles.message}>
          <Link href="/explore/">Explore creators <ArrowRight size={17} aria-hidden /></Link>
        </div>
      ) : (
        <div className={styles.search}>
          <label>
            <Search size={18} aria-hidden />
            <input
              ref={search}
              type="search"
              placeholder={query.hasNextPage ? "Filter loaded creators" : "Find a creator you follow"}
              aria-label="Filter creators you follow"
              value={filter}
              onChange={(event) => filterCreators(event.target.value)}
            />
          </label>
          {filter && (
            <button type="button" aria-label="Clear filter"
              onPointerDown={event => {
                keepTyping.current = document.activeElement === search.current;
                if (keepTyping.current) event.preventDefault();
              }}
              onClick={event => {
                filterCreators("");
                // Keep typing if the keyboard is open. A tap after dismissal
                // should restore the list without summoning it again.
                if (keepTyping.current || event.detail === 0) search.current?.focus({ preventScroll: true });
              }}
            >
              <X size={18} aria-hidden />
            </button>
          )}
        </div>
      )}
      <p className={styles.feedback} role="status">{feedback}</p>
      {term && (following.length > 0 || query.hasNextPage) && !profiles.length && (
        <div className={styles.message}>
          {query.hasNextPage ? "No matches in loaded creators." : "No matching creators."}
        </div>
      )}
      {profiles.map((profile) => (
        <div key={profile.profileId} className={styles.row}>
          <a
            className={styles.profile}
            href={`/profiles/${encodeURIComponent(profile.username)}/`}
          >
            <Avatar key={profile.image?.url} profile={profile} />
            <div className={styles.details}>
              <strong>{profile.displayName}</strong>
              <span>@{profile.username}</span>
            </div>
          </a>
          <ProfileSubscriptionButton
            profileId={profile.profileId}
            username={profile.username}
            onUnfollow={id => removeCreator(id, profile.username)}
            only="follow"
            compact
          />
        </div>
      ))}
      {query.isError && (
        <p className={styles.message} role="alert">
          Couldn’t refresh this list.
          <button onClick={() => void query.refetch()}>Try again</button>
        </p>
      )}
      {query.hasNextPage && (
        <button
          className={styles.load}
          onClick={() => void query.fetchNextPage()}
          disabled={query.isFetching}
        >
          {query.isFetchingNextPage ? "Loading…" : "Load more creators"}
        </button>
      )}
    </section>
  );
}
