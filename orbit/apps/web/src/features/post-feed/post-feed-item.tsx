import { memo, useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, FileMinus2, LockKeyhole, Maximize, Minimize, Settings, Trash2 } from "lucide-react";
import { useAuth } from "@/features/auth/auth-provider";
import { signInLink } from "@/features/auth/flow";
import { accessPrompt } from "@/features/profile/access-prompt";
import { postHeadline, type ProfilePostDetail, type ProfilePostSummary } from "@/features/profile/profile-data";
import { ActionRail } from "@/features/social/action-rail";
import { ProfileSubscriptionButton } from "@/features/subscriptions/profile-subscription-button";
import { PostCaption } from "./post-caption";
import { PostMedia } from "./post-media";
import { MediaLoading } from "./post-media-image-layer";
import styles from "./post-feed.module.css";

export type DeleteMode = "soft" | "force";

type Post = ProfilePostSummary | ProfilePostDetail;
type PostFeedItemProps = {
  thumbnail: ProfilePostSummary["thumbnail"];
  canManagePost: boolean;
  isImageCover: boolean;
  isDeletingPost: boolean;
  isActive: boolean;
  onImageError?: () => void;
  username: string;
  onDelete: (username: string, post: ProfilePostDetail, deleteMode?: DeleteMode) => void;
  onToggleImageFit: () => void;
  post: Post;
  postError: string | null;
  retry?: () => void;
};

const dateFormatter = new Intl.DateTimeFormat("en", {
  day: "numeric",
  month: "short",
  year: "numeric",
});

function LockedPost({ username, post }: { username: string; post: Post }) {
  const { account } = useAuth();
  const members = post.visibility === "MEMBERS";
  const followers = post.visibility === "FOLLOWERS";
  const preview = postHeadline(post);

  return (
    <div className={styles.locked}>
      <LockKeyhole aria-hidden size={32} />
      <h2>{members ? "Members only" : followers ? "Followers only" : "Sign in to view"}</h2>
      {preview && <div className={styles.publicPreview} dir="auto">{preview}</div>}
      <p>{accessPrompt(post, "@" + username, Boolean(account))}</p>
      {account && (members || followers) ? (
        <ProfileSubscriptionButton
          username={username}
          profileId={post.profileId}
          only={members ? "support" : "follow"}
        />
      ) : members && post.membershipPlan === null ? (
        <a href={`/profiles/${encodeURIComponent(username)}/`}>View creator</a>
      ) : (
        <Link href={signInLink(`/profiles/${username}/posts/${post.postId}/`)}>
          {members ? "Sign in to join" : followers ? "Sign in to follow" : "Sign in"}
        </Link>
      )}
    </div>
  );
}

function PostOwnerMenu({
  isDeletingPost,
  onDelete,
  post,
}: {
  isDeletingPost: boolean;
  onDelete: (post: ProfilePostDetail, deleteMode?: DeleteMode) => void;
  post: ProfilePostDetail;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  function closeAndFocus() {
    setIsOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }

  useEffect(() => {
    if (!isOpen) return;
    const events = new AbortController();
    const options = { signal: events.signal, capture: true };
    const close = () => setIsOpen(false);
    const outside = (event: Event) => {
      if (event.target instanceof Node && !menu.current?.contains(event.target)) close();
    };

    // Let outside taps continue to the post, including other dialogs and swipes.
    document.addEventListener("pointerdown", outside, options);
    document.addEventListener("focusin", outside, options);
    document.addEventListener("orbit:dialogchange", close, options);
    window.addEventListener("pagehide", close, options);
    document.addEventListener("keydown", event => {
      if (event.key !== "Escape") return;
      event.preventDefault(); // Keep the viewer open on the first Escape.
      closeAndFocus();
    }, options);
    return () => events.abort();
  }, [isOpen]);

  function remove(mode: DeleteMode) {
    onDelete(post, mode);
    closeAndFocus();
  }

  return (
    <div ref={menu} className={styles.postMenu}>
      <button
        ref={trigger}
        aria-controls={isOpen ? panelId : undefined}
        aria-expanded={isOpen}
        aria-label="Manage post"
        title="Manage post"
        className={styles.postMenuButton}
        onClick={() => setIsOpen(value => !value)}
        type="button"
      >
        <Settings size={21} aria-hidden />
      </button>
      {isOpen && (
        <div id={panelId} role="group" aria-label="Owner actions" className={styles.postMenuPanel}>
          <button disabled={isDeletingPost} onClick={() => remove("soft")} type="button">
            <FileMinus2 size={18} aria-hidden />
            {isDeletingPost ? "Removing…" : "Remove from profile"}
          </button>
          <button disabled={isDeletingPost} onClick={() => remove("force")} type="button">
            <Trash2 size={18} aria-hidden />
            Delete permanently
          </button>
        </div>
      )}
    </div>
  );
}

export const PostFeedItem = memo(function PostFeedItem({
  username,
  thumbnail,
  canManagePost,
  isImageCover,
  isDeletingPost,
  isActive,
  onDelete,
  onImageError,
  onToggleImageFit,
  post,
  postError,
  retry,
}: PostFeedItemProps) {
  const date = new Date(post.createdAt);

  return (
    <section className={styles.feedItem}>
      <div
        className={styles.mediaStage}
        onErrorCapture={(event) => {
          if (event.target instanceof HTMLImageElement) onImageError?.();
        }}
      >
        {retry ? (
          <div className={styles.locked}>
            <p role="alert">Couldn’t load this post.</p>
            <button type="button" onClick={retry}>Try again</button>
          </div>
        ) : post.checkFollowerAccess ? <MediaLoading /> : post.locked ? (
          isActive && <LockedPost post={post} username={username} />
        ) : (
          <PostMedia
            thumbnail={thumbnail}
            isActive={isActive}
            isImageCover={isImageCover}
            post={post}
          />
        )}
        {!post.locked && !retry && (
          <button
            aria-label={isImageCover ? "Fit media" : "Fill screen"}
            aria-pressed={isImageCover}
            className={styles.fitButton}
            onClick={onToggleImageFit}
            type="button"
          >
            {isImageCover ? <Minimize size={19} aria-hidden /> : <Maximize size={19} aria-hidden />}
          </button>
        )}
      </div>
      <footer className={styles.folio}>
        <div className={styles.postContent}>
          <div className={styles.byline}>
            <a href={`/profiles/${encodeURIComponent(username)}/`}>
              <span>@{username}</span><ArrowUpRight size={15} aria-hidden />
            </a>
            {!Number.isNaN(date.getTime()) && (
              <time dateTime={post.createdAt}>{dateFormatter.format(date)}</time>
            )}
          </div>
          {isActive && !retry && !post.locked && !post.checkFollowerAccess && "media" in post && post.caption && (
            <PostCaption post={post} />
          )}
          {postError && <p className={styles.postError} role="alert">{postError}</p>}
        </div>
        <div className={styles.postActions}>
          {isActive && !retry && ("media" in post || post.locked) && (
            <ActionRail
              post={post}
              profile={{ username, displayName: username }}
              locked={Boolean(post.locked)}
              active={isActive}
            />
          )}
        </div>
      </footer>
      {isActive && canManagePost && "media" in post && (
        <PostOwnerMenu
          isDeletingPost={isDeletingPost}
          onDelete={(detail, mode) => onDelete(username, detail, mode)}
          post={post}
        />
      )}
    </section>
  );
});
