import Image from "next/image";
import Link from "next/link";
import { ArrowUpRight, LockKeyhole, Orbit } from "lucide-react";
import type { FeedPost } from "./catalog";
import styles from "./home.module.css";

export function UpNext({ posts, step }: { posts: FeedPost[]; step: (count: number) => void }) {
  return (
    <aside className={styles.upNext} aria-label="Up next">
      <div className={styles.shelfTitle}>
        <h2>{posts.length ? "Up next" : "More from Orbit"}</h2>
        <Link href="/orbits/">Curate a feed <ArrowUpRight size={15} /></Link>
      </div>
      <div className={styles.previews}>
        {posts.map((post, i) => {
          // Never use a creator's full media as a miniature or reveal gated art.
          const photo = post.postId.startsWith("orbit-") ? post.media[0]?.url : post.profile.image?.url;
          return (
            <button type="button" key={post.postId} onClick={() => step(i + 1)}
              aria-label={"View post by @" + post.profile.username}>
              <span>
                {post.locked ? <LockKeyhole size={23} /> :
                  photo ? <Image src={photo} width={155} height={113} alt="" /> : <Orbit size={28} />}
              </span>
              <strong>{post.profile.displayName}</strong>
            </button>
          );
        })}
        {!posts.length && <Link className={styles.discover} href="/explore/">Discover more creators <ArrowUpRight size={17} /></Link>}
      </div>
    </aside>
  );
}
