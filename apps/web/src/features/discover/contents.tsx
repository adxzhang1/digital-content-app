import { useEffect, useMemo, useRef, useState } from "react";
import { skipToken, useQuery } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, LockKeyhole } from "lucide-react";
import { Modal } from "@/ui/modal";
import { useAuth } from "@/features/auth/auth-provider";
import { Avatar } from "@/features/profile/avatar";
import { postHeadline, type ProfilePostDetail } from "@/features/profile/profile-data";
import { postDetailQueryKey } from "@/features/profile/post-cache";
import { useListingPosts, withFeedDetail } from "./use-listing-posts";
import type { FeedPost } from "./catalog";
import styles from "./contents.module.css";

const pageSize = 12;
export const folio = (value: number) => String(value).padStart(2, "0");

export function Contents({ posts, index, step, close }: {
  posts: FeedPost[];
  index: number;
  step: (count: number) => void;
  close: () => void;
}) {
  const [start, setStart] = useState(() => index - index % pageSize);
  const list = useRef<HTMLDivElement>(null);
  const offset = start >= posts.length ? 0 : start;
  const end = Math.min(offset + pageSize, posts.length);
  // The active card can renew its links while this dialog is open. Observe
  // that same detail without requesting the rest of the archive.
  const { account } = useAuth();
  const active = posts[index];
  const { data } = useQuery<ProfilePostDetail>({
    queryKey: [...postDetailQueryKey(active.profile.username, active.postId), account?.userId ?? null],
    queryFn: skipToken,
  });
  const visible = useMemo(() => posts.slice(offset, end).map(post =>
    post === active ? withFeedDetail(post, data) : post
  ), [posts, offset, end, active, data]);
  const listings = useListingPosts(visible);

  useEffect(() => {
    const el = list.current!;
    const current = el.querySelector<HTMLElement>("[aria-current]");
    el.scrollTop = current ? current.offsetTop - (el.clientHeight - current.clientHeight) / 2 : 0;
  }, [offset]);

  return (
    <Modal title="Contents" onClose={close} dismissOnBackdrop>
      <div ref={list} className={styles.list}>
        {listings.map((post, position) => {
          const number = offset + position;
          const restricted = post.visibility === "MEMBERS" ? "Members only" : "Followers only";
          const title = postHeadline(post);
          return (
            <button
              className={styles.row} type="button" key={post.postId}
              aria-current={number === index ? "true" : undefined}
              onClick={() => { close(); step(number - index); }}
            >
              <b>{folio(number + 1)}</b>
              <Avatar profile={post.profile} size={37} />
              <span>
                <strong>{post.profile.displayName}</strong>
                <small>{post.locked ? [restricted, title].filter(Boolean).join(" · ") : title || "@" + post.profile.username}</small>
              </span>
              {post.locked ? <LockKeyhole size={16} /> : <ArrowRight size={16} />}
            </button>
          );
        })}
      </div>
      {posts.length > pageSize && (
        <div className={styles.paging}>
          <button type="button" aria-label="Previous contents page" disabled={!offset}
            onClick={() => setStart(offset - pageSize)}><ArrowLeft size={18} /></button>
          <span aria-live="polite">{folio(offset+1)} – {folio(end)} of {posts.length} loaded</span>
          <button type="button" aria-label="Next contents page" disabled={end === posts.length}
            onClick={() => setStart(end)}><ArrowRight size={18} /></button>
        </div>
      )}
    </Modal>
  );
}
