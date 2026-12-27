"use client";

import { useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, Images, LockKeyhole, Play, Search, X } from "lucide-react";
import { Avatar, CreatorRow, Follow } from "@/features/discover/creator";
import { useCreatorSearch } from "@/features/discover/use-creator-search";
import { useFeed } from "@/features/discover/use-feed";
import { collections, matches, originals, uniqueCreators, type Creator, type FeedPost } from "@/features/discover/catalog";
import { postLink } from "@/features/social/editorial";
import styles from "./explore.module.css";

function Tile({ post }: { post: FeedPost }) {
  const [error, setError] = useState(false);
  const first = post.media[0];
  const { username } = post.profile;
  const content = post.locked ? (post.visibility === "MEMBERS" ? "Members only" : "Followers only") : post.caption;
  return (
    <a className={styles.tile} href={postLink(username, post.postId)} aria-label={`@${username} · ${content}`}>
      {first?.url && !error && !post.locked ? (
        <Image unoptimized fill alt="" src={first.url} onError={() => setError(true)} />
      ) : (
        <div className={styles.restricted}>
          {post.locked && <LockKeyhole size={22} />}
          {post.locked ? content : "Open post"}
        </div>
      )}
      <span className={styles.type}>
        {post.mediaCount > 1 ? <Images size={19} /> : first?.type === "VIDEO" && <Play size={19} fill="currentColor" />}
      </span>
      <strong>@{username}</strong>
    </a>
  );
}

function Original({ creator }: { creator: Creator }) {
  const posts = originals.filter(post => post.profileId === creator.profileId);
  return (
    <main className={styles.page}>
      <Link className={styles.back} href="/explore/"><ArrowLeft size={18} /> Explore</Link>
      <div className={styles.profile}>
        <Avatar creator={creator} size={92} />
        <div>
          <h1>{creator.displayName}</h1>
          <p>@{creator.username} · {creator.topic}</p>
        </div>
        <Follow creator={creator} />
      </div>
      <p className={styles.note}>
        An <Link href="/about/#originals">Orbit Original</Link> gallery. Follows, likes and notes stay on this device.
      </p>
      <div className={styles.grid}>
        {posts.map(post => <Tile key={post.postId} post={post} />)}
      </div>
    </main>
  );
}

const topics = [...new Set(collections.map(c => c.topic))];

function Directory({ initial, focus, topic, people }: {
  initial: string; focus: boolean; topic: string; people: boolean;
}) {
  const { feed, posts, waiting } = useFeed({ grid: true });
  const router = useRouter();
  const [search, setSearch] = useState(initial);
  const username = search.trim().toLowerCase().replace(/^@/, "");
  const remote = useCreatorSearch(topic ? "" : search);
  const filtered = posts.filter(post => (!topic || post.profile.topic === topic) && matches(post, search));
  const found = new Set(remote.creators.map(creator => creator.profileId));
  const creators = uniqueCreators([
    ...remote.creators, ...filtered.filter(post => !found.has(post.profileId)).map(post => post.profile),
  ]);

  function url(next: string, creators = false) {
    const params = new URLSearchParams();
    if (next) params.set("topic", next);
    if (creators) params.set("view", "creators");
    if (search) params.set("q", search);
    return "/explore/" + (params.size ? "?" + params : "");
  }

  return (
    <main className={styles.page}>
      <header className={styles.heading}>
        <h1>Explore</h1>
        <form role="search" className={styles.search} onSubmit={event => {
          event.preventDefault();
          event.currentTarget.querySelector("input")?.blur();
          router.replace(url(topic, people), { scroll: false });
        }}>
          <Search size={20} />
          <input autoFocus={focus} autoComplete="off" maxLength={60} spellCheck="false" autoCapitalize="none" enterKeyHint="search"
            aria-label="Search creators and posts" placeholder="Try a username, topic or caption"
            value={search} onChange={event => setSearch(event.target.value)} />
          {search && <button type="button" aria-label="Clear search" onClick={() => setSearch("")}><X size={18} /></button>}
        </form>
      </header>
      <nav aria-label="Filter content" className={styles.chips}>
        <Link aria-current={!people && !topic ? "page" : undefined} href={url("")}>All posts</Link>
        <Link aria-current={people ? "page" : undefined} href={url("", true)}>Creators</Link>
        {topics.map(name => (
          <Link key={name} aria-current={name === topic ? "page" : undefined} href={url(name ?? "")}>{name}</Link>
        ))}
      </nav>
      {remote.loading && !remote.more && (
        <p className={styles.status} role="status">Searching creators…</p>
      )}
      {(people || username) && creators.length > 0 && (
        <div className={styles.creators}>
          {creators.map(creator => (
            <CreatorRow
              creator={creator} key={creator.profileId}
              showFollow={!found.has(creator.profileId)}
            />
          ))}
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
      {!people && filtered.length > 0 && (
        <div className={styles.grid}>
          {filtered.map(post => <Tile post={post} key={post.postId} />)}
        </div>
      )}
      {creators.length === 0 && !remote.loading && !remote.error && !remote.more && !waiting && !feed.isFetching && (
        <section className={styles.empty}>
          <h2>No matches here</h2>
          <p>Try the first letters of a username or choose another topic.</p>
          <Link href="/explore/" onClick={() => setSearch("")}>Reset filters</Link>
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
    <Directory key={params.get("q")} initial={params.get("q")?.slice(0, 60) ?? ""} focus={params.has("search")}
      people={params.get("view") === "creators"} topic={topics.includes(topic) ? topic : ""} />
  );
}
