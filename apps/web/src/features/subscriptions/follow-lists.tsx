import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { useRef, useState } from "react";
import type { AppAccount } from "@/features/auth/account-api";
import { collections, creatorUrl, type Creator } from "@/features/discover/catalog";
import { Avatar } from "@/features/discover/creator";
import { useEditorial } from "@/features/social/editorial";
import { SubscriptionList } from "./subscription-list";
import styles from "./subscription-list.module.css";

export function FollowLists({ account }: { account: AppAccount | null }) {
  const local = useEditorial(account?.userId);
  const followed = collections.filter(creator => local.collection[creator.profileId]?.saved);
  const [error, setError] = useState("");
  const action = useRef<HTMLAnchorElement>(null);

  function unfollow(creator: Creator) {
    try {
      local.update(creator.profileId, { saved: false });
      setError("");
      action.current?.focus({ preventScroll: true });
    } catch {
      setError("Couldn’t unfollow @" + creator.username + ". Check your browser’s storage settings and try again.");
    }
  }

  const synced = account && <SubscriptionList key="synced" />;
  const originals = (
    <section key="originals" className={styles.list} aria-label="Orbit Originals">
      <div className={styles.heading}>
        <h2>Orbit Originals</h2>
        {followed.length > 0 && <span>{followed.length}</span>}
      </div>
      <p className={styles.scope}>
        {!followed.length && "Follow an Original to see them here. "}
        {account
          ? "This list stays in this browser for @" + account.username + "."
          : "Anyone using this browser can see guest follows."}
      </p>
      {followed.map(creator => (
        <div className={styles.row} key={creator.profileId}>
          <Link className={styles.profile} href={creatorUrl(creator)} prefetch={false}>
            <Avatar creator={creator} />
            <div className={styles.details}>
              <strong>{creator.displayName}</strong>
              <span>@{creator.username}</span>
            </div>
          </Link>
          <button className={styles.unfollow} type="button"
            aria-label={"Unfollow @" + creator.username} onClick={() => unfollow(creator)}>
            Unfollow
          </button>
        </div>
      ))}
      {error && <p className={styles.message} role="alert">{error}</p>}
      <Link className={styles.browse} ref={action} href={followed.length ? "/?tab=following" : "/explore/?view=creators"}>
        {followed.length ? "Open Following" : "Explore Originals"} <ArrowRight size={17} aria-hidden />
      </Link>
    </section>
  );

  // An empty gallery stays below the account list. Keep followed Originals
  // within reach even when the account list contains many pages.
  return followed.length ? [originals, synced] : [synced, originals];
}
