import { useEffect, useMemo, useState } from "react";
import Image from "next/image";
import { CircleCheck, Film, Heart, Images, MessageCircle, Pencil, Search, UploadCloud } from "lucide-react";
import { maxPhotosPerPost } from "@digital-content/core/media";
import { KeyboardGuide } from "@/ui/keyboard-guide";
import { useProfilePosts } from "@/features/profile/use-profile-posts";
import { useThumbnailRefresh } from "@/features/profile/use-thumbnail-refresh";
import type { ProfilePostSummary } from "@/features/profile/profile-data";
import { audiences, visiblePosts, type LibraryFilter, type LibraryOrder } from "@/features/create-post/studio";
import { ManagePost } from "./manage-post";
import styles from "./page.module.css";

type Props = { username: string; onCreate: () => void };

export function StudioLibrary(props: Props) {
  const [notice, setNotice] = useState<string>();
  useEffect(() => {
    if (!notice) return;
    const clear = () => setNotice(undefined);
    const lifetime = new AbortController();
    const { signal } = lifetime;
    const timer = window.setTimeout(clear, 4500);
    document.addEventListener("orbit:dialogchange", () => {
      if (document.querySelector("dialog[open]")) clear();
    }, { signal });
    document.addEventListener("input", clear, { signal });
    window.addEventListener("pagehide", clear, { signal });
    return () => {
      window.clearTimeout(timer);
      lifetime.abort();
    };
  }, [notice]);

  // Keep the live region mounted even when the last visible row disappears.
  return (
    <>
      <PostList {...props} onNotice={setNotice} />
      <div role="status" aria-atomic="true" className={styles.postNotice}>
        {notice && <span><CircleCheck size={18} aria-hidden />{notice}</span>}
      </div>
    </>
  );
}

function PostList({ username, onCreate, onNotice }: Props & { onNotice: (message?: string) => void }) {
  const query = useProfilePosts(username, true);
  const renew = useThumbnailRefresh(username);
  const [selected, setSelected] = useState<ProfilePostSummary>();
  const [order, setOrder] = useState<LibraryOrder>("newest");
  const [filter, setFilter] = useState<LibraryFilter>("ALL");
  const [search, setSearch] = useState("");
  const posts = useMemo(() => query.data?.pages.flatMap(page => page.posts) ?? [], [query.data]);
  const results = useMemo(() => visiblePosts(posts, filter, order, search), [posts, filter, order, search]);

  if (query.isPending) return <p className={styles.loading} role="status" aria-label="Loading posts"><span /></p>;
  if (query.isError && !query.data) {
    return (
      <div className={styles.empty} role="alert">
        Couldn’t load your posts.
        <button className={styles.button} onClick={() => void query.refetch()}>Try again</button>
      </div>
    );
  }
  if (!posts.length && !query.hasNextPage) {
    return (
      <div className={styles.empty}>
        <UploadCloud size={36} />
        <h2>Share your first post</h2>
        <p>Choose up to {maxPhotosPerPost} photos or one short video. You decide who can see each post.</p>
        <button className={styles.button} onClick={onCreate}>Create post</button>
      </div>
    );
  }

  return (
    <section aria-label="Published posts" className={styles.library}>
      <KeyboardGuide inline />
      <div className={styles.filters}>
        <label>
          <Search size={17} />
          <input type="search" placeholder="Search captions and previews" aria-label="Search captions and previews"
            value={search} onChange={event => setSearch(event.target.value)} />
        </label>
        <select aria-label="Audience" value={filter}
          onChange={event => setFilter(event.target.value as LibraryFilter)}>
          <option value="ALL">All audiences</option>
          {Object.entries(audiences).map(([value, label]) =>
            <option key={value} value={value}>{label}</option>,
          )}
        </select>
        <select aria-label="Sort posts" value={order}
          onChange={event => setOrder(event.target.value as LibraryOrder)}>
          <option value="newest">Newest first</option>
          <option value="likes">Most likes</option>
          <option value="comments">Most comments</option>
        </select>
      </div>
      {query.hasNextPage && (
        <p className={styles.hint}>Showing {results.length} of {posts.length} loaded posts. Load more to include older posts.</p>
      )}
      {query.isError && !query.isFetchNextPageError && (
        <p role="alert" className={styles.error}>Couldn’t refresh. These posts may be out of date.</p>
      )}
      {results.length ? (
        <ul className={styles.rows}>
          {results.map(post => (
            <li key={post.postId} className={styles.row}>
              <a className={styles.open} href={`/profiles/${username}/posts/${post.postId}/`}>
                <Thumbnail key={post.thumbnail?.url} post={post} renew={renew} />
                <span className={styles.summary}>
                  <strong>{post.caption || post.publicPreview || (post.thumbnail?.type === "VIDEO" ? "Video" : "Photo post")}</strong>
                  <small>{new Date(post.createdAt).toLocaleDateString()} · {audiences[post.visibility ?? "SIGNED_IN"]}</small>
                </span>
              </a>
              <div className={styles.engagement}>
                <span><Heart size={15} aria-label="Likes" /> {post.likeCount.toLocaleString()}</span>
                <span><MessageCircle size={15} aria-label="Comments" /> {(post.commentCount ?? 0).toLocaleString()}</span>
              </div>
              <button className={styles.icon} aria-label="Manage post" onClick={() => setSelected(post)}>
                <Pencil size={17} />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <div role="status" className={styles.empty}>
          No matching posts.
          <button className={styles.button} onClick={() => { setFilter("ALL"); setSearch(""); }}>Clear filters</button>
        </div>
      )}
      {query.hasNextPage && (
        <button disabled={query.isFetching} className={styles.button} onClick={() => void query.fetchNextPage()}>
          {query.isFetchingNextPage ? "Loading…" : query.isFetchNextPageError ? "Try loading more again" : "Load more"}
        </button>
      )}
      {selected && <ManagePost username={username} post={selected} onClose={message => {
        setSelected(undefined);
        onNotice(message);
      }} />}
    </section>
  );
}

function Thumbnail({ post, renew }: {
  post: ProfilePostSummary;
  renew: ReturnType<typeof useThumbnailRefresh>;
}) {
  const video = post.thumbnail?.type === "VIDEO";
  const [failed, setFailed] = useState(false);
  return (
    <span className={styles.thumb}>
      {post.thumbnail?.url && !failed ? (
        <Image alt="" src={post.thumbnail.url} width={58} height={74} loading="lazy" onError={() => {
          setFailed(true);
          void renew(post.postId);
        }} />
      ) : video ? <Film size={18} /> : <Images size={18} />}
      {video ? <span><Film size={12} /></span> : post.mediaCount > 1 && (
        <span><Images size={12} /> {post.mediaCount}</span>
      )}
    </span>
  );
}
