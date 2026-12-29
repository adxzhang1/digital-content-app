"use client";

import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeft, ArrowUpRight, Images, LockKeyhole, Orbit, Play, Search, X } from "lucide-react";
import { KeyboardGuide } from "@/ui/keyboard-guide";
import { CreatorRow, Follow } from "@/features/discover/creator";
import { Avatar } from "@/features/profile/avatar";
import { useCreatorSearch } from "@/features/discover/use-creator-search";
import { useFeed } from "@/features/discover/use-feed";
import { useListingPosts } from "@/features/discover/use-listing-posts";
import { postHeadline } from "@/features/profile/profile-data";
import { collections, creatorUrl, matches, originals, uniqueCreators, type Creator, type FeedPost } from "@/features/discover/catalog";
import { postLink } from "@/features/social/editorial";
import styles from "./explore.module.css";

// Order the opening spread of the house collection after the first live page.
const opening = ["orbit-7", "orbit-6", "orbit-12"];
const gallery = [
  ...opening.flatMap(id => originals.filter(post => post.postId === id)),
  ...originals.filter(post => !opening.includes(post.postId)),
];

function Artwork({ post, eager = false }: { post: FeedPost; eager?: boolean }) {
  const [error, setError] = useState(false);
  const first = post.media[0];
  const portrait = !post.postId.startsWith("orbit-") && first?.width > 0 && first.height > first.width;
  return (
    <span className={styles.artwork} aria-hidden>
      {first?.url && !error && !post.locked
        ? <Image unoptimized fill alt="" src={first.url} data-portrait={portrait || undefined}
            loading={eager ? "eager" : "lazy"} onError={() => setError(true)} />
        : <span className={styles.restricted}>{post.locked ? <LockKeyhole /> : <Images />}</span>}
      {!post.locked && (post.mediaCount > 1 || first?.type === "VIDEO") && (
        <span className={styles.type}>
          {post.mediaCount > 1 ? <><Images size={15} /> {post.mediaCount}</> : <Play size={14} fill="currentColor" />}
        </span>
      )}
    </span>
  );
}

function Tile({ post, eager, byline }: { post: FeedPost; eager: boolean; byline: boolean }) {
  const { username, displayName, topic } = post.profile;
  const audience = post.visibility === "MEMBERS" ? "Members only" : "Followers only";
  const headline = postHeadline(post);
  const content = post.locked ? [audience, headline].filter(Boolean).join(" · ") : headline;
  return (
    <a className={styles.tile} href={postLink(username, post.postId)} aria-label={`@${username} · ${content || "Open post"}`}>
      <Artwork post={post} eager={eager} />
      {byline && (
        <span className={styles.byline}>
          <Avatar profile={post.profile} size={23} />
          <span>{displayName}</span>
          {topic && <small>{topic}</small>}
          <ArrowUpRight size={17} aria-hidden />
        </span>
      )}
      {content && <strong>{content}</strong>}
    </a>
  );
}

function Gallery({ posts, feature = false, byline = true }: { posts: FeedPost[]; feature?: boolean; byline?: boolean }) {
  return (
    <div className={styles.grid} data-feature={feature && posts.length >= 3 ? true : undefined}>
      {posts.map((post, index) => <Tile post={post} key={post.postId} eager={index === 0} byline={byline} />)}
    </div>
  );
}

function Original({ creator }: { creator: Creator }) {
  const posts = originals.filter(post => post.profileId === creator.profileId);
  return (
    <main className={styles.page}>
      <Link className={styles.back} href="/explore/"><ArrowLeft size={18} /> Explore</Link>
      <div className={styles.profile}>
        <Avatar profile={creator} size={92} />
        <div className={styles.identity}>
          <h1>{creator.displayName}</h1>
          <p>@{creator.username} · {creator.topic}</p>
        </div>
        <div className={styles.profileActions}>
          <Follow creator={creator} />
          <Link href={"/orbits/?original=" + encodeURIComponent(creator.username)}>
            <Orbit size={16} aria-hidden /> Add to orbit
          </Link>
        </div>
      </div>
      <p className={styles.note}>
        An <Link href="/about/#originals">Orbit Original</Link> gallery. Follows, likes and notes stay on this device.
      </p>
      <div className={styles.portfolio}><Gallery posts={posts} byline={false} /></div>
    </main>
  );
}

const topics = [...new Set(collections.map(c => c.topic))];

const readSearch = (params: Pick<URLSearchParams, "get">) => params.get("q")?.slice(0, 60) ?? "";

function directoryUrl(topic: string, people: boolean, term: string) {
  const params = new URLSearchParams();
  if (topic) params.set("topic", topic);
  if (people) params.set("view", "creators");
  if (term) params.set("q", term);
  return "/explore/" + (params.size ? "?" + params : "");
}

function Directory({ search: initial, focus, topic, people }: {
  search: string; focus: boolean; topic: string; people: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState(initial);
  const timer = useRef(0);
  const composing = useRef(false);
  const mirrored = useRef<string[]>([]);
  const source = useRef<{ url: string; focus: boolean } | null>(null);

  function cancelPending() {
    window.clearTimeout(timer.current);
    timer.current = 0;
  }

  function commit(value: string) {
    cancelPending();
    if (composing.current || location.pathname !== "/explore/") return;
    const next = directoryUrl(topic, people, value);
    if (next === location.pathname + location.search) return;
    mirrored.current.push(next);
    try {
      window.history.replaceState(null, "", next);
    } catch {
      // A browser can rate-limit history writes. Preserve the local draft.
      mirrored.current.pop();
    }
  }

  function flushSearch() {
    if (timer.current && input.current) commit(input.current.value);
  }

  function updateSearch(value: string, immediate = false) {
    setSearch(value);
    cancelPending();
    if (composing.current) return;
    // Save clears and pastes immediately. Coalesce individual keystrokes.
    if (!value || immediate) commit(value);
    else timer.current = window.setTimeout(() => commit(value), 300);
  }

  useLayoutEffect(() => {
    function restore() {
      mirrored.current = [];
      cancelPending();
      composing.current = false;
      setSearch(readSearch(new URLSearchParams(location.search)));
    }
    window.addEventListener("popstate", restore);
    return () => {
      cancelPending();
      window.removeEventListener("popstate", restore);
    };
  }, []);

  const keepEarlyInput = useEffectEvent(() => {
    const field = input.current;
    if (field && field.value !== initial) updateSearch(field.value, true);
  });

  useLayoutEffect(() => {
    const url = directoryUrl(topic, people, initial);
    const previous = source.current;
    if (previous?.url === url && previous.focus === focus) return;
    source.current = { url, focus };
    // The server-rendered input can already contain text when React takes over.
    // Adopt it once, including when Strict Mode replays the layout effect.
    if (!previous) return keepEarlyInput();

    // Next can commit a previous replaceState between two native input
    // events. Only external navigation should change text or move the caret.
    const committed = mirrored.current.lastIndexOf(url);
    if (committed !== -1) {
      // Next can skip intermediate updates when multiple edits settle together.
      mirrored.current.splice(0, committed + 1);
      return;
    }
    mirrored.current = [];
    cancelPending();
    composing.current = false;
    setSearch(initial);
  }, [initial, topic, people, focus]);

  useEffect(() => {
    function focusSearch(event: KeyboardEvent) {
      if (event.key !== "/" || event.ctrlKey || event.altKey || event.metaKey || event.defaultPrevented ||
          document.querySelector("dialog[open]") ||
          (event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable]"))) return;
      event.preventDefault();
      input.current?.focus();
    }
    document.addEventListener("keydown", focusSearch);
    return () => document.removeEventListener("keydown", focusSearch);
  }, []);
  const username = search.trim().toLowerCase().replace(/^@/, "");
  const remote = useCreatorSearch(topic ? "" : search);
  const feature = !topic && !username && !people;
  const { feed, posts: entries, waiting } = useFeed({ gallery: feature ? gallery : originals });
  const posts = useListingPosts(entries);
  const filtered = feature
    ? posts
    : posts.filter(post => (!topic || post.profile.topic === topic) && matches(post, search));
  const found = new Set(remote.creators.map(creator => creator.profileId));
  const creators = uniqueCreators([
    ...remote.creators, ...filtered.filter(post => !found.has(post.profileId)).map(post => post.profile),
  ]);
  const covers = new Map<string, FeedPost>();
  if (people && !username) {
    for (const post of posts) {
      if (!covers.has(post.profileId) && !post.locked && post.media[0]?.url) covers.set(post.profileId, post);
    }
  }

  function url(next: string, creators = false) {
    return directoryUrl(next, creators, search);
  }

  function clearSearch() {
    const field = input.current;
    if (!field) return;
    composing.current = false;
    updateSearch("");
    field.focus();
  }

  return (
    <main className={styles.page} onClickCapture={event => {
      if (event.target instanceof Element && event.target.closest("a[href]")) flushSearch();
    }}>
      <KeyboardGuide inline />
      <header className={styles.heading}>
        <h1>Explore<svg className={styles.burst} viewBox="0 0 48 48" aria-hidden>
          {[0, 30, 60, 90, 120, 150].map(angle => (
            <path key={angle} stroke="currentColor" strokeWidth="5" d="M24 1v46" transform={`rotate(${angle} 24 24)`} />
          ))}
        </svg></h1>
        <form role="search" className={styles.search} onSubmit={event => {
          event.preventDefault();
          if (composing.current) return;
          flushSearch();
          input.current?.blur();
        }}>
          <Search size={20} />
          <input ref={input} autoFocus={focus} autoComplete="off" autoCorrect="off" maxLength={60} spellCheck="false" autoCapitalize="none" enterKeyHint="search"
            aria-label="Search creators and posts" aria-keyshortcuts="/" placeholder="Search creators and posts"
            value={search} onChange={event => {
              const edit = event.nativeEvent as InputEvent;
              updateSearch(event.currentTarget.value, edit.inputType === "insertFromPaste" || (edit.data?.length ?? 0) > 1);
            }}
            onBlur={flushSearch}
            onCompositionStart={() => {
              composing.current = true;
              cancelPending();
            }}
            onCompositionEnd={event => {
              composing.current = false;
              updateSearch(event.currentTarget.value, true);
            }} />
          {search ? <button type="button" aria-label="Clear search" onClick={clearSearch}><X size={18} /></button>
            : <kbd aria-hidden>/</kbd>}
        </form>
      </header>
      <nav aria-label="Filter content" className={styles.chips}>
        <Link prefetch={false} aria-current={!people && !topic ? "page" : undefined} href={url("")}>All posts</Link>
        <Link prefetch={false} aria-current={people ? "page" : undefined} href={url("", true)}>Creators</Link>
        {topics.map(name => (
          <Link prefetch={false} key={name} aria-current={name === topic ? "page" : undefined} href={url(name ?? "")}>{name}</Link>
        ))}
      </nav>
      {remote.loading && !remote.more && (
        <p className={styles.status} role="status">Searching creators…</p>
      )}
      {(people || username) && creators.length > 0 && (
        <div className={styles.creators} data-covers={covers.size > 0 || undefined}>
          {creators.map(creator => {
            const cover = covers.get(creator.profileId);
            return (
              <div key={creator.profileId}>
                {cover && <a href={creatorUrl(creator)} aria-label={`View @${creator.username}’s gallery`} tabIndex={-1}>
                  <Artwork post={cover} />
                </a>}
                <CreatorRow creator={creator} showFollow={!found.has(creator.profileId)} />
              </div>
            );
          })}
        </div>
      )}
      {remote.error ? (
        <div role="alert" className={styles.status}>
          Couldn’t search creators.
          <button type="button" onClick={remote.retry}>Retry search</button>
        </div>
      ) : remote.more && (
        <button type="button" className={styles.load} disabled={remote.loading} onClick={remote.loadMore}>
          {remote.loading ? "Loading creators…" : "Load more creators"}
        </button>
      )}
      {!people && filtered.length > 0 && <Gallery posts={filtered} feature={feature} />}
      {!people && !filtered.length && waiting && !search && (
        <p role="status" className={styles.status}>Loading posts…</p>
      )}
      {creators.length === 0 && !remote.loading && !remote.error && !remote.more && !waiting && !feed.isFetching && (
        <section className={styles.empty}>
          <h2>No matches here</h2>
          <p>Try the first letters of a username or choose another topic.</p>
          <Link href="/explore/">Reset filters</Link>
        </section>
      )}
      {(feed.hasNextPage || feed.isError) && !topic && (!people || !username) && (
        <button className={styles.load} disabled={feed.isFetching}
          onClick={() => void (feed.hasNextPage ? feed.fetchNextPage() : feed.refetch())}>
          {feed.isFetching ? "Loading…" : feed.isError ? "Retry live feed" : "Load more"}
        </button>
      )}
    </main>
  );
}

export function Explore() {
  const params = useSearchParams();
  const profile = collections.find(item => item.username === params.get("creator"));
  if (profile) return <Original creator={profile} />;
  const topic = params.get("topic") ?? "";
  return (
    <Directory search={readSearch(params)} focus={params.has("search")}
      people={params.get("view") === "creators"} topic={topics.includes(topic) ? topic : ""} />
  );
}
