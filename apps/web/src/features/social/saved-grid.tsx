"use client";

import { useInfiniteQuery, useMutation, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { ArrowRight, Bookmark, ImageOff, LayoutGrid, List } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { useState } from "react";
import { isAuthSessionLoading, useAuth } from "@/features/auth/auth-provider";
import { signInLink } from "@/features/auth/flow";
import { postLink, useEditorial } from "./editorial";
import { GuestOriginals, type OriginalRef } from "./guest-originals";
import { isSavedKey, savedKey, socialApi, type SavedPage, type SavedPost } from "./social-api";
import styles from "./saved-grid.module.css";

type Sample = OriginalRef & {
  thumbnail?: { url?: string } | null;
  media?: readonly { url?: string }[];
  shareUrl?: string;
};

function Cover({ src }: { src?: string }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) return <ImageOff size={22} aria-hidden />;
  return <Image src={src} unoptimized fill alt="" onError={() => setFailed(true)} />;
}

function EmptyLibrary({ samples }: { samples: readonly Sample[] }) {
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
          <div key={index}><span><Cover src={src} /></span></div>
        ))}
      </div>
      <div className={styles.intro}>
        <h2>Save your favorites</h2>
        <p>Tap the bookmark on a post to keep it here for later.</p>
        <Link className={styles.primary} href="/">Browse posts <ArrowRight size={17} aria-hidden /></Link>
      </div>
    </div>
  );
}

export function SavedGrid({ samples = [] }: { samples?: readonly Sample[] }) {
  const { account, session } = useAuth();
  const [view, setView] = useState<"grid" | "list">("grid");
  const userId = account?.userId;
  const client = useQueryClient();
  const editorial = useEditorial(userId);
  const queryKey = savedKey(userId);
  const query = useInfiniteQuery({
    queryKey,
    enabled: Boolean(userId),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => socialApi.saved(pageParam, signal),
    getNextPageParam: (page, _pages, _last, previous) =>
      page.nextCursor && !previous.includes(page.nextCursor) ? page.nextCursor : undefined,
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
  });

  const remove = useMutation({
    mutationFn: async (id: string) => {
      if (id.startsWith("orbit-")) return editorial.update(id, { saved: false });
      await socialApi.save(id, false);
      client.setQueryData(isSavedKey(userId, id), false);
      await client.cancelQueries({ queryKey });
      client.setQueryData<InfiniteData<SavedPage>>(queryKey, current => current && {
        ...current,
        pages: current.pages.map(page => ({
          ...page,
          saved: page.saved.filter(post => post.postId !== id),
        })),
      });
    },
  });

  if (isAuthSessionLoading(session) || (userId && query.isPending)) {
    return <p role="status" className={styles.hint}>Loading saved posts…</p>;
  }

  const local = samples.filter(sample => editorial.collection[sample.postId]?.saved);
  const posts: (SavedPost & { shareUrl?: string })[] = [
    ...local.map(sample => ({
      postId: sample.postId,
      username: sample.profile.username,
      caption: sample.caption,
      thumbnail: sample.thumbnail?.url ?? sample.media?.[0]?.url,
      shareUrl: sample.shareUrl,
    })),
    ...(query.data?.pages.flatMap(page => page.saved) ?? []),
  ];
  const empty = !query.isError && !posts.length && !query.hasNextPage;
  return (
    <section className={styles.library} aria-label="Your saved posts">
      {account && <GuestOriginals key={account.userId} account={account} samples={samples} />}
      {empty && <EmptyLibrary samples={samples} />}
      {posts.length > 0 && (
        <div className={styles.toolbar}>
          <span role="status">
            {posts.length}{query.hasNextPage && "+"} {posts.length === 1 && !query.hasNextPage ? "post" : "posts"}
          </span>
          <div role="group" aria-label="Library layout">
            <button type="button" aria-label="Grid view" aria-pressed={view === "grid"} onClick={() => setView("grid")}>
              <LayoutGrid size={18} aria-hidden />
            </button>
            <button type="button" aria-label="List view" aria-pressed={view === "list"} onClick={() => setView("list")}>
              <List size={20} aria-hidden />
            </button>
          </div>
        </div>
      )}
      {remove.error && <p role="alert">{remove.error.message}</p>}
      {query.isError && (
        <p role="alert">
          Couldn’t load saved posts.{" "}
          <button onClick={() => void query.refetch()} disabled={query.isFetching}>Try again</button>
        </p>
      )}
      {posts.length > 0 && (
        <ul className={styles.grid} data-view={view}>
          {posts.map(({ postId, thumbnail, username, caption, shareUrl }) => (
            <li key={postId}>
              {username ? (
                <a
                  href={shareUrl ?? postLink(username, postId)}
                  aria-label={"Open post by @" + username + (caption ? " – " + caption : "")}
                >
                  <span className={styles.cover}><Cover key={thumbnail} src={thumbnail} /></span>
                  <span className={styles.detail}>
                    <span>@{username}</span>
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
      {query.hasNextPage && (
        <button
          className={styles.more}
          disabled={query.isFetching}
          onClick={() => void query.fetchNextPage()}
        >
          {query.isFetching ? "Loading…" : "Load more"}
        </button>
      )}
      {local.length > 0 && <p className={styles.hint}>
        {account ? "Saved Orbit Originals stay on this device." :
          "Anyone signed out in this browser can see guest saves. After signing in, you can import yours here."}
      </p>}
      {!account && (
        <p className={styles.hint}>
          <Link href={signInLink("/saved/")}>Sign in</Link> to sync creator posts across devices.
        </p>
      )}
    </section>
  );
}
