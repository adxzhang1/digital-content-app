import { memo, useState } from "react";
import { CopyLink } from "@/app/copy-link";
import Link from "next/link";
import { PostMedia } from "./post-media";
import styles from "./post-feed.module.css";
import type {
  ProfilePostDetail,
  ProfilePostSummary,
} from "@/features/profile/profile-data";

export type DeleteMode = "soft" | "force";

export type PostFeedItemProps = {
  thumbnail: ProfilePostSummary["thumbnail"];
  canManagePost: boolean;
  isImageCover: boolean;
  isDeletingPost: boolean;
  isActive: boolean;
  isLiked: boolean;
  likeDisabled: boolean;
  likeCount: number;
  onImageError?: () => void;
  username: string;
  onDelete: (username: string, post: ProfilePostDetail, deleteMode?: DeleteMode) => void;
  onToggleImageFit: () => void;
  onLike: (username: string, postId: string) => void;
  post: ProfilePostSummary | ProfilePostDetail;
  postError: string | null;
};

const formatCount = new Intl.NumberFormat("en").format;
const postDateFormatter = new Intl.DateTimeFormat("en", {
  day: "numeric",
  month: "short",
  year: "numeric",
});

const formatPostDate = (value: string) => {
  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return "";
  }

  return postDateFormatter.format(date);
};

function PostContent({
  username,
  post,
  postError,
}: {
  username: string;
  post: ProfilePostSummary | ProfilePostDetail;
  postError: string | null;
}) {
  return (
    <div className={styles.postContent}>
      <div className={styles.byline}>
        <Link href={"/profiles/"+encodeURIComponent(username)}>@{username}</Link>
        <CopyLink label="Copy link" path={`/profiles/${encodeURIComponent(username)}/posts/${encodeURIComponent(post.postId)}`} />
      </div>
      <time className={styles.postDate} dateTime={post.createdAt}>
        {formatPostDate(post.createdAt)}
      </time>
      {post.caption ? (
        <p className={styles.caption}>{post.caption}</p>
      ) : null}
      {postError ? <p className={styles.postError}>{postError}</p> : null}
    </div>
  );
}

function PostActions({
  isImageCover,
  isLiked,
  likeDisabled,
  likeCount,
  onToggleImageFit,
  onLike,
}: {
  isImageCover: boolean;
  isLiked: boolean;
  likeDisabled: boolean;
  likeCount: number;
  onToggleImageFit: () => void;
  onLike: () => void;
}) {
  return (
    <div className={styles.postActions}>
      <button
        className={isLiked ? styles.likeButtonActive : styles.likeButton}
        aria-label={isLiked ? "Unlike post" : "Like post"}
        aria-pressed={isLiked}
        disabled={likeDisabled}
        onClick={onLike}
        type="button"
      >
        <svg
          aria-hidden="true"
          className={styles.likeIcon}
          fill={isLiked ? "currentColor" : "none"}
          viewBox="0 0 24 24"
        >
          <path
            d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78L12 21.23l8.84-8.84a5.5 5.5 0 0 0 0-7.78Z"
            stroke="currentColor"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="2"
          />
        </svg>
      </button>
      <strong>{formatCount(likeCount)}</strong>
      <button
        aria-label={isImageCover ? "Contain image" : "Cover image"}
        aria-pressed={isImageCover}
        className={styles.fitButton}
        onClick={onToggleImageFit}
        type="button"
      >
        <svg
          aria-hidden="true"
          className={styles.fitIcon}
          fill="none"
          viewBox="0 0 24 24"
        >
          <path
            d="M8 3H3v5M16 3h5v5M21 16v5h-5M3 16v5h5"
            stroke="currentColor"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="2"
          />
        </svg>
      </button>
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

  return (
    <div className={styles.postMenu}>
      <button
        aria-expanded={isOpen}
        aria-label="Post options"
        className={styles.postMenuButton}
        onClick={() => setIsOpen((currentValue) => !currentValue)}
        type="button"
      >
        <svg aria-hidden="true" viewBox="0 0 24 24">
          <circle cx="5" cy="12" r="1.8" />
          <circle cx="12" cy="12" r="1.8" />
          <circle cx="19" cy="12" r="1.8" />
        </svg>
      </button>
      {isOpen ? (
        <div className={styles.postMenuPanel}>
          <button
            disabled={isDeletingPost}
            onClick={() => onDelete(post)}
            type="button"
          >
            {isDeletingPost ? "Deleting..." : "Delete"}
          </button>
          <button
            disabled={isDeletingPost}
            onClick={() => onDelete(post, "force")}
            type="button"
          >
            Delete permanently
          </button>
        </div>
      ) : null}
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
  isLiked,
  likeDisabled,
  likeCount,
  onDelete,
  onImageError,
  onToggleImageFit,
  onLike,
  post,
  postError,
}: PostFeedItemProps) {
  const ownerPost =
    isActive && canManagePost && "media" in post ? post : null;

  return (
    <section className={styles.feedItem}>
      <div
        className={styles.mediaStage}
        onErrorCapture={(event) => {
          if (event.target instanceof HTMLImageElement) onImageError?.();
        }}
      >
        <PostMedia
          thumbnail={thumbnail}
          isActive={isActive}
          isImageCover={isImageCover}
          post={post}
        />
      </div>
      <PostContent username={username} post={post} postError={postError} />
      <PostActions
        isImageCover={isImageCover}
        likeDisabled={likeDisabled}
        isLiked={isLiked}
        likeCount={likeCount}
        onToggleImageFit={onToggleImageFit}
        onLike={() => onLike(username, post.postId)}
      />
      {ownerPost ? (
        <PostOwnerMenu
          isDeletingPost={isDeletingPost}
          onDelete={(detail, mode) => onDelete(username, detail, mode)}
          post={ownerPost}
        />
      ) : null}
    </section>
  );
});
