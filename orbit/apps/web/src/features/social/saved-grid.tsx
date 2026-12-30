"use client";

import { useInfiniteQuery, useMutation, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { ArrowRight, Bookmark, ImageOff, LayoutGrid, List, LockKeyhole, UserRound } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { useMemo, useState } from "react";
import { isAuthSessionLoading, useAuth, type AuthSessionState } from "@/features/auth/auth-provider";
import { signInLink } from "@/features/auth/flow";
import { expiresAt } from "@/features/profile/media-refresh";
import { useHistoryFlag } from "@/features/profile/use-history-flag";
import { useNextMediaExpiry } from "@/features/profile/use-media-expiry";
import { firebaseAuth } from "@/lib/firebase";
import { postLink, useEditorial } from "./editorial";
import { GuestOriginals, type OriginalRef } from "./guest-originals";
import { isSavedKey, savedKey, socialApi, SocialRequestError, type SavedPage, type SavedPost } from "./social-api";
import styles from "./saved-grid.module.css";

type Sample = OriginalRef & {
  thumbnail?: { url?: string } | null;
  media?: readonly { url?: string }[];
  shareUrl?: string;
};

type Card = SavedPost & { shareUrl?: string; expired?: boolean };

// One deadline for the whole library. An expired private card remains a
// bookmark, but only opening the post or revalidating can renew its preview.
function useSavedPreviews(data?: InfiniteData<SavedPage>): Card[] {
  const posts = useMemo(() => data?.pages.flatMap(page => page.saved) ?? [], [data]);
  const deadlines = useMemo(() => posts.map(post => {
    if (!post.username || post.visibility === "PUBLIC") return Infinity;
    const deadline = expiresAt(post.thumbnail);
    // A known restricted caption without a usable signed cover has no safe
    // preview lifetime. Older API responses may lack the audience field.
    return post.visibility && !Number.isFinite(deadline) ? 0 : deadline;
  }), [posts]);
  const next = useNextMediaExpiry(Infinity, deadlines);
  return posts.map((post, index) => deadlines[index] < next
    ? { postId: post.postId, username: post.username, expired: true }
    : post);
}

function Cover({ src, eager }: { src?: string; eager?: boolean }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) return <ImageOff size={22} aria-hidden />;
  return <Image src={src} unoptimized fill alt="" loading={eager ? "eager" : "lazy"} onError={() => setFailed(true)} />;
}

function EmptyLibrary({ samples, guest }: { samples: readonly Sample[]; guest: boolean }) {
  const photos = ["orbit-10", "orbit-14", "orbit-12"]
    .map(id => samples.find(sample => sample.postId === id)?.media?.[0]?.url);
  return (
    <div className={styles.empty}>
      <div className={styles.prints} aria-hidden>
        <svg viewBox="0 0 440 300" fill="none">
          <ellipse cx="220" cy="150" rx="226" ry="92" stroke="currentColor" transform="rotate(-23 220 150)" />
          <ellipse cx="220" cy="150" rx="226" ry="93" stroke="currentColor" transform="rotate(-14 220 150)" />
          <circle cx="405" cy="56" r="6" fill="currentColor" />
          <circle cx="60" cy="257" r="8" fill="var(--coral)" />
        </svg>
        {photos.map((src, index) => (
          <div key={index}><span><Cover src={src} eager /></span></div>
        ))}
      </div>
      <div className={styles.intro}>
        <h2>Save your favorites</h2>
        <p>Tap the bookmark on {guest ? "an Orbit Original" : "a post"} to save it here.</p>
        <Link className={styles.primary} href="/">Browse posts <ArrowRight size={17} aria-hidden /></Link>
      </div>
    </div>
  );
}

export function SavedGrid({ samples = [] }: { samples?: readonly Sample[] }) {
  const { session } = useAuth();
  const loading = isAuthSessionLoading(session);
  const owner = session.status === "ready" ? session : undefined;
  return (
    <>
      <header className={styles.heading}>
        <h1>Saved<Bookmark aria-hidden fill="currentColor" strokeWidth={1.5} /></h1>
        {!loading && (
          <>
            <span><UserRound size={15} aria-hidden />{owner ? "@" + owner.account.username : "Guest"}</span>
            <p>{owner
              ? "Creator posts sync across devices. Orbit Originals stay in this browser."
              : "Anyone using this browser can see guest saves."}</p>
          </>
        )}
      </header>
      {loading ? <p role="status" className={styles.hint}>Loading saved posts…</p> :
        <Library key={owner?.account.userId ?? "guest"} owner={owner} samples={samples} />}
    </>
  );
}

function Library({ owner, samples }: {
  owner?: Extract<AuthSessionState, { status: "ready" }>;
  samples: readonly Sample[];
}) {
  const [list, showList] = useHistoryFlag("orbitSavedList");
  const [locked, setLocked] = useState(false);
  const account = owner?.account;
  const user = owner?.firebaseUser;
  const userId = account?.userId;
  const client = useQueryClient();
  const editorial = useEditorial(userId);
  const queryKey = savedKey(userId);

  async function withAccess<T>(request: () => Promise<T>, signal?: AbortSignal) {
    if (!user || firebaseAuth.currentUser !== user) throw new Error("Your account changed.");
    try {
      const result = await request();
      if (firebaseAuth.currentUser !== user) throw new Error("Your account changed.");
      return result;
    } catch (error) {
      if (error instanceof SocialRequestError && (error.status === 401 || error.status === 403) &&
          !signal?.aborted && firebaseAuth.currentUser === user) {
        // Either endpoint can revoke access. Drop every page, including
        // thumbnails, and cancel a concurrent read before offering a retry.
        setLocked(true);
        client.removeQueries({ queryKey, exact: true });
      }
      throw error;
    }
  }

  const query = useInfiniteQuery({
    queryKey,
    enabled: !!user && !locked,
    gcTime: 0,
    networkMode: "always",
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => withAccess(
      () => socialApi.saved(pageParam, AbortSignal.any([signal, AbortSignal.timeout(15_000)])), signal
    ),
    getNextPageParam: (page, _pages, _last, previous) =>
      page.nextCursor && !previous.includes(page.nextCursor) ? page.nextCursor : undefined,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
  });

  const remove = useMutation({
    gcTime: 0,
    mutationFn: async (id: string) => {
      if (id.startsWith("orbit-")) return editorial.update(id, { saved: false });
      await withAccess(() => socialApi.save(id, false, AbortSignal.timeout(15_000)));
      client.setQueryData(isSavedKey(userId, id), false);
      // A read started before this deletion may return an old page. Require
      // a fresh response instead of cancelling an in-flight access check.
      if (client.isFetching({ queryKey, exact: true })) {
        await client.invalidateQueries({ queryKey, exact: true });
        return;
      }
      client.setQueryData<InfiniteData<SavedPage>>(queryKey, current => current && {
        ...current,
        pages: current.pages.map(page => ({
          ...page,
          saved: page.saved.filter(post => post.postId !== id),
        })),
      });
    },
  });

  // React Query retains stale data after failed refetches. Only a successful
  // check on this mount can authorize rendering remote cards or their URLs.
  const ready = !!user && !locked && query.isFetchedAfterMount && !query.isRefetching &&
    (query.isSuccess || query.isFetchNextPageError);
  const loading = !!user && !locked && !ready && !query.isError;
  const more = ready && query.hasNextPage;
  const local = samples.filter(sample => editorial.collection[sample.postId]?.saved);
  const remote = useSavedPreviews(ready ? query.data : undefined);
  const posts: Card[] = [
    ...local.map(sample => ({
      postId: sample.postId,
      username: sample.profile.username,
      caption: sample.caption,
      thumbnail: sample.thumbnail?.url ?? sample.media?.[0]?.url,
      shareUrl: sample.shareUrl,
    })),
    ...remote,
  ];
  const empty = !locked && !loading && !query.isError && !posts.length && !more;
  return (
    <section className={styles.library} aria-label="Your saved posts">
      {account && <GuestOriginals key={account.userId} account={account} samples={samples} />}
      {loading && <p role="status" className={styles.hint}>Loading saved posts…</p>}
      {empty && <EmptyLibrary samples={samples} guest={!account} />}
      {posts.length > 0 && (
        <div className={styles.toolbar}>
          <span role="status">
            {posts.length}{more && "+"} {posts.length === 1 && !more ? "post" : "posts"}
          </span>
          <div role="group" aria-label="Library layout">
            <button type="button" aria-label="Grid view" aria-pressed={!list} onClick={() => showList(false)}>
              <LayoutGrid size={18} aria-hidden />
            </button>
            <button type="button" aria-label="List view" aria-pressed={list} onClick={() => showList(true)}>
              <List size={20} aria-hidden />
            </button>
          </div>
        </div>
      )}
      {remove.error && !(locked && remove.error instanceof SocialRequestError) && (
        <p role="alert">{remove.error.message}</p>
      )}
      {locked ? (
        <p role="alert">
          We couldn’t verify access to your saved creator posts.{" "}
          <button onClick={() => { remove.reset(); setLocked(false); }}>Check access again</button>
        </p>
      ) : query.isError && (
        <p role="alert">
          Couldn’t load saved posts.{" "}
          <button onClick={() => void (query.isFetchNextPageError ? query.fetchNextPage() : query.refetch())}
            disabled={query.isFetching}>Try again</button>
        </p>
      )}
      {posts.length > 0 && (
        <ul className={styles.grid} data-view={list ? "list" : "grid"}>
          {posts.map(({ postId, thumbnail, username, caption, shareUrl, expired }, index) => (
            <li key={postId}>
              {username ? (
                <a
                  href={shareUrl ?? postLink(username, postId)}
                  aria-label={"Open post by @" + username + (expired ? " to check access" : caption ? " – " + caption : "")}
                >
                  <span className={styles.cover}>
                    {expired ? <LockKeyhole size={22} aria-hidden /> : <Cover key={thumbnail} src={thumbnail} eager={index === 0} />}
                  </span>
                  <span className={styles.detail}>
                    <span>@{username}</span>
                    {expired && <span className={styles.check}>Open to check access</span>}
                    {caption && <strong>{caption}</strong>}
                  </span>
                </a>
              ) : (
                <div className={styles.missing}>
                  <span className={styles.cover}><ImageOff size={24} aria-hidden /></span>
                  <span>Post unavailable</span>
                </div>
              )}
              <button
                className={styles.remove}
                aria-label={"Remove " + (username ? "@" + username + "’s post" : "unavailable post") + " from saved"}
                title="Remove from saved"
                onClick={() => remove.mutate(postId)}
                disabled={remove.isPending}
              >
                <Bookmark size={18} fill="currentColor" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      {more && !query.isFetchNextPageError && (
        <button
          className={styles.more}
          disabled={query.isFetching}
          onClick={() => void query.fetchNextPage()}
        >
          {query.isFetching ? "Loading…" : "Load more"}
        </button>
      )}
      {!account && (
        <p className={styles.hint}>
          <Link href={signInLink("/saved/")}>Sign in</Link>{" "}
          {local.length ? "to import Originals or save creator posts." : "to sync saved creator posts."}
        </p>
      )}
    </section>
  );
}
