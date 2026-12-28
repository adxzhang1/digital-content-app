"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowLeft, ArrowUp, BookOpen, Orbit as Planet, Search, UsersRound } from "lucide-react";
import Link from "next/link";
import { useAuth } from "@/features/auth/auth-provider";
import { useFeed } from "./use-feed";
import { restoredPost, savePosition } from "./feed-position";
import { Contents, folio } from "./contents";
import { Post } from "./post";
import { starters, type Orbit } from "@/features/orbits/orbit-api";
import { useOrbits } from "@/features/orbits/use-orbits";
import styles from "./home.module.css";

function Tabs({ following, orbit }: { following: boolean; orbit?: Orbit }) {
  if (orbit) return (
    <nav className={styles.tabs} aria-label="Current orbit">
      <Link className={styles.currentOrbit} href="/orbits/"><ArrowLeft size={18} /> <span>{orbit.title}</span> <Planet size={19} /></Link>
    </nav>
  );
  return (
    <nav className={styles.tabs} aria-label="Feed">
      <Link href="/" aria-current={!following ? "page" : undefined}>Spotlight</Link>
      <Link href="/?tab=following" aria-current={following ? "page" : undefined}>Following</Link>
      <Link aria-label="Search" className={styles.search} href="/explore/?search=1"><Search size={22} /></Link>
    </nav>
  );
}

export function Home() {
  const router = useRouter();
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k" && !document.querySelector("dialog[open]")) {
        event.preventDefault();
        router.push("/explore/?search=1");
      }
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [router]);
  const params = useSearchParams();
  const following = params.get("tab") === "following";
  const post = params.get("post");
  const orbit = params.get("orbit");
  return (
    <main className={styles.home}>
      {orbit ? <OrbitFeed key={orbit} id={orbit} /> : <Timeline following={following} first={post} />}
    </main>
  );
}

function OrbitFeed({ id }: { id: string }) {
  const starter = starters.find(item => item.orbitId === id);
  const { shelf, waiting } = useOrbits(!starter);
  if (waiting) return <div className={styles.empty} role="status">Loading orbit…</div>;
  const orbit = starter ?? shelf.data?.orbits.find(item => item.orbitId === id);
  if (orbit) return <Timeline following={false} first={null} orbit={orbit} />;
  return (
    <div className={styles.empty}>
      <Planet size={33} />
      <h1>Orbit unavailable</h1>
      <p>{shelf.isError ? "Check your connection and reopen this feed." : "This private feed isn’t available in your current library."}</p>
      <Link href="/orbits/">Your orbits</Link>
    </div>
  );
}

type TimelineProps = { following: boolean; first: string | null; orbit?: Orbit };

function Timeline(props: TimelineProps) {
  const { account } = useAuth();
  const scope = JSON.stringify([account?.userId, props.following, props.first, props.orbit?.orbitId, props.orbit?.revision]);
  return <Reader key={scope} scope={scope} {...props} />;
}

function Reader({ following, first, orbit, scope }: TimelineProps & { scope: string }) {
  const { account } = useAuth();
  const client = useQueryClient();
  const { posts, feed, waiting, hidden } = useFeed({ following, firstId: first, orbit });
  const [open, setOpen] = useState(false);
  const [selected, select] = useState(() => {
    const restored = restoredPost(client, scope);
    return { id: restored ?? first, at: 0, restored: !!restored };
  });
  const found = posts.findIndex(post => post.postId === selected.id);
  // If muting removes the current post, keep the reader near their place.
  const index = found >= 0 ? found : Math.max(0, Math.min(selected.at, posts.length - 1));
  const viewer = useRef<HTMLDivElement>(null);
  const { hasNextPage, isFetching, fetchNextPage, isError } = feed;

  // Preserve the current post if a background refresh or page arrival adds
  // posts above it. Scrolling itself updates selection, never the reverse.
  const previousOrder = useRef<string[]>([]);
  useLayoutEffect(() => {
    const element = viewer.current;
    const previous = previousOrder.current;
    previousOrder.current = posts.map(post => post.postId);
    if (!element || previous[index] === posts[index]?.postId) return;
    const anchor = () => element.scrollTo({ top: element.clientHeight * index, behavior: "instant" });
    anchor();
    // Removing the snap target mid-animation can leave one compositor frame
    // pending. Reconcile it after layout, only when replacing existing cards.
    if (previous.length) {
      const frame = requestAnimationFrame(anchor);
      return () => cancelAnimationFrame(frame);
    }
  }, [posts, index]);

  // Safari can resize the scrollport before finishing a swipe or updating
  // the snap target. Re-anchor to the active post before interpreting any
  // scroll offset in the new viewport.
  const frameHeight = useRef(0);
  const anchorOnResize = useCallback((element: HTMLDivElement) => {
    const height = element.clientHeight;
    if (!height || height === frameHeight.current) return false;
    frameHeight.current = height;
    element.scrollTo({ top: index * height, behavior: "instant" });
    return true;
  }, [index]);
  const hasPosts = posts.length > 0;
  useLayoutEffect(() => {
    const element = viewer.current;
    if (!element) return;
    anchorOnResize(element);
    const observer = new ResizeObserver(() => anchorOnResize(element));
    observer.observe(element);
    return () => observer.disconnect();
  }, [anchorOnResize, hasPosts]);

  const step = useCallback((direction: number) => {
    const element = viewer.current;
    if (!element) return;
    element.scrollTo({
      top: (index + direction) * element.clientHeight,
      behavior: Math.abs(direction) > 1 || matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    });
  }, [index]);

  useEffect(() => {
    function keyboard(event: KeyboardEvent) {
      if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey ||
          document.querySelector("dialog[open]") ||
          (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]'))) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        step(event.key === "ArrowDown" ? 1 : -1);
      }
    }
    window.addEventListener("keydown", keyboard);
    return () => window.removeEventListener("keydown", keyboard);
  }, [step]);

  const remaining = posts.length - index;
  const prefetchedAt = useRef<string | undefined>(undefined);
  const currentId = posts[index]?.postId;
  useEffect(() => {
    // History traversal only restores loaded posts. Never replay pagination
    // to find an expired position or prefetch again until the reader moves.
    if (selected.restored || !hasNextPage || isFetching || isError || !currentId) return;
    // At most one automatic request per active post. Empty or duplicate
    // pages must never set off a chain of background reads.
    if (remaining <= 3 && prefetchedAt.current !== currentId) {
      prefetchedAt.current = currentId;
      void fetchNextPage();
    }
  }, [selected.restored, currentId, remaining, hasNextPage, isFetching, isError, fetchNextPage]);

  const noResults = !posts.length && !waiting;
  const atEnd = remaining === 1 && !hasNextPage && !waiting && !isError;
  return (
    <>
      <section className={styles.stage} aria-label="Posts">
        <div className={styles.bar}>
          <Tabs following={following} orbit={orbit} />
          {posts.length > 1 && (
            <div className={styles.arrows}>
              <button type="button" aria-label="Open contents" title="Contents" aria-haspopup="dialog"
                className={styles.counter} onClick={() => setOpen(true)}>
                <BookOpen size={18} />
                <b>{folio(index+1)}</b>
                <progress value={index + 1} max={posts.length} aria-label="Post position" />
                <span>{folio(posts.length)}{hasNextPage && "+"}</span>
              </button>
              {open && <Contents posts={posts} index={index} step={step} close={() => setOpen(false)} />}
              <button aria-label="Previous post" disabled={!index} onClick={() => step(-1)}><ArrowUp size={18} /></button>
              <button aria-label="Next post" title={atEnd ? "End of feed" : undefined}
                disabled={remaining === 1} onClick={() => step(1)}>
                <ArrowDown size={18} />
                {atEnd && <span className={styles.end}>End</span>}
              </button>
            </div>
          )}
        </div>
        {waiting && !posts.length && <div className={styles.skeleton} role="status" aria-label="Loading posts" />}
        {posts.length > 0 && (
          <div className={styles.viewer} ref={viewer} onScroll={event => {
            const el = event.currentTarget;
            if (anchorOnResize(el)) return;
            const next = Math.round(el.scrollTop / frameHeight.current);
            if (posts[next] && next !== index) {
              const id = posts[next].postId;
              select({ id, at: next, restored: false });
              savePosition(client, scope, id);
            }
          }}>
            {posts.map((post, i) => (
              <div key={post.postId} className={styles.frame} inert={index !== i} aria-hidden={index !== i}>
                {Math.abs(i - index) <= 1 && <Post item={post} active={index === i} next={posts.slice(i+1, i+4)} step={step} />}
              </div>
            ))}
          </div>
        )}
        {noResults && (
          <div className={styles.empty}>
            <UsersRound size={38} />
            <h1>{isError ? "Couldn’t load posts" : following ? "Your following feed" : "More to explore"}</h1>
            <p>{isError ? "Check your connection, then try again." : hasNextPage ? "Load the next page to see more posts." : hidden ? "These posts are muted. Open More and choose Muted creators to bring them back." : orbit ? "New posts by these creators will appear here." : "Follow creators to see their latest posts here."}</p>
            {!isError && <Link href="/explore/">Explore creators</Link>}
            {!account && following && <Link href="/auth/?next=%2F%3Ftab%3Dfollowing">Sign in</Link>}
          </div>
        )}
        {(isError || (hasNextPage && (remaining <= 1 || !feed.data?.pages.at(-1)?.posts.length))) && (
          <button type="button" className={styles.retry} disabled={isFetching}
            onClick={() => void (hasNextPage ? fetchNextPage() : feed.refetch())}>
            {isFetching ? "Loading…" : isError ? "Retry live feed" : "Load more posts"}
          </button>
        )}
      </section>
    </>
  );
}
