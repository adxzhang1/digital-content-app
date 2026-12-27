"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import Image from "next/image";
import { ArrowUpRight, Search } from "lucide-react";
import { useAuth } from "@/features/auth/auth-provider";
import { collections, uniqueCreators, editorialUrl, type FeedPost } from "./catalog";
import { CreatorRow } from "./creator";
import styles from "./home.module.css";

const sidebarViewport = "(min-width: 1021px)";
function watchSidebar(notify: () => void) {
  const media = matchMedia(sidebarViewport);
  media.addEventListener("change", notify);
  return () => media.removeEventListener("change", notify);
}

export function Suggestions({ posts }: { posts: FeedPost[] }) {
  const { account } = useAuth();
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const visible = useSyncExternalStore(watchSidebar, () => matchMedia(sidebarViewport).matches, () => false);

  useEffect(() => {
    function handle(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k" &&
          !document.querySelector("dialog[open]")) {
        event.preventDefault();
        if (input.current?.offsetWidth) input.current.focus();
        else router.push("/explore/?search=1");
      }
    }
    window.addEventListener("keydown", handle);
    return () => window.removeEventListener("keydown", handle);
  }, [router]);

  // A CSS-hidden sidebar would still request every creator's follow state.
  if (!visible) return null;
  const suggestions = uniqueCreators([
    ...posts.filter(post => !post.location).map(post => post.profile),
    ...[2, 1, 5, 3, 4, 6, 0].map(i => collections[i]),
  ]).filter(creator => creator.profileId !== account?.profileId).slice(0, 5);

  return (
    <aside className={styles.suggestions} aria-label="Discover">
      <form className={styles.lookup} role="search" action="/explore/">
        <Search size={19} />
        <input ref={input} aria-label="Search creators" name="q" placeholder="Search creators" maxLength={60} autoComplete="off" />
        <kbd>⌘ K</kbd>
      </form>
      <div className={styles.blockTitle}>
        <h2>Suggested creators</h2>
        <Link href="/explore/?view=creators">See all</Link>
      </div>
      <div className={styles.list}>
        {suggestions.map(creator => <CreatorRow key={creator.profileId} creator={creator} />)}
      </div>
      <div className={styles.topics}>
        <h2>Explore topics</h2>
        <div>
          {([["Travel", 12], ["Music", 2], ["Outdoors", 7], ["Art", 15]] as const).map(([name, id]) => (
            <Link key={id} href={"/explore/?topic=" + name}>
              <Image src={editorialUrl(id)} width={172} height={95} alt="" />
              <span>{name}</span><ArrowUpRight size={15} />
            </Link>
          ))}
        </div>
      </div>
      <div className={styles.foot}>
        <Link href="/about/">About</Link>
        <Link href="/about/#community">Guidelines</Link>
        <Link href="/about/#privacy">Privacy</Link>
      </div>
    </aside>
  );
}
