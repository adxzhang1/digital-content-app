"use client";

import { useInfiniteQuery, useMutation, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { Bookmark, ImageOff } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { useState } from "react";
import { isAuthSessionLoading, useAuth } from "@/features/auth/auth-provider";
import { signInLink } from "@/features/auth/flow";
import { postLink, useEditorial } from "./editorial";
import { isSavedKey, savedKey, socialApi, type SavedPage, type SavedPost } from "./social-api";
import styles from "./saved-grid.module.css";

type Sample = {
  postId: string;
  profile: { username: string };
  caption?: string;
  thumbnail?: { url?: string } | null;
  media?: readonly { url?: string }[];
  shareUrl?: string;
};

function Cover({ src }: { src?: string }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) return <ImageOff size={22} aria-hidden />;
  return <Image src={src} unoptimized fill alt="" onError={() => setFailed(true)} />;
}

export function SavedGrid({ samples = [] }: { samples?: readonly Sample[] }) {
  const { account, session } = useAuth();
  const userId = account?.userId;
  const client = useQueryClient();
  const editorial = useEditorial(userId);
  const queryKey = savedKey(userId);
  const query = useInfiniteQuery({
    queryKey,
    enabled: Boolean(userId),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => socialApi.saved(pageParam, signal),
    getNextPageParam: page => page.nextCursor,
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
      {empty && (
        <div className={styles.empty}>
          <div><Bookmark size={30} aria-hidden /></div>
          <h2>Save your favorites</h2>
          <p>Tap the bookmark on a post to find it here later.</p>
          <Link className={styles.primary} href="/">Browse posts</Link>
        </div>
      )}
      {local.length > 0 && <p className={styles.hint}>Saved Orbit Originals stay on this device.</p>}
      {remove.error && <p role="alert">{remove.error.message}</p>}
      {query.isError && (
        <p role="alert">
          Couldn’t load saved posts.{" "}
          <button onClick={() => void query.refetch()} disabled={query.isFetching}>Try again</button>
        </p>
      )}
      {posts.length > 0 && (
        <ul className={styles.grid}>
          {posts.map(({ postId, thumbnail, username, caption, shareUrl }) => (
            <li key={postId}>
              {username ? (
                <a
                  href={shareUrl ?? postLink(username, postId)}
                  aria-label={"Open post by @" + username + (caption ? " – " + caption : "")}
                >
                  <Cover key={thumbnail} src={thumbnail} />
                  <span>@{username}</span>
                </a>
              ) : <span>Post unavailable</span>}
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
      {!account && (
        <p className={styles.hint}>
          <Link href={signInLink("/saved/")}>Sign in</Link> to sync creator posts across devices.
        </p>
      )}
    </section>
  );
}
