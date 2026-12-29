"use client";

import {
  skipToken,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
} from "@tanstack/react-query";
import { Bookmark, Check, Ellipsis, Forward, Heart, LockKeyhole, MessageCircle } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useAuth } from "@/features/auth/auth-provider";
import { signInLink } from "@/features/auth/flow";
import { postDetailQueryKey } from "@/features/profile/post-cache";
import { setPostLike } from "@/features/profile/profile-post-api";
import { postHeadline, type ProfilePostDetail } from "@/features/profile/profile-data";
import { Comments } from "./comments";
import { postLink, useEditorial } from "./editorial";
import { PostOptions, ReportContent, type CommentTarget } from "./post-options";
import { Sheet } from "./sheet";
import { commentsKey, isSavedKey, savedKey, socialApi, type CommentPage } from "./social-api";
import styles from "./action-rail.module.css";
import sheet from "./sheet.module.css";

type ActionProps = {
  post: Pick<ProfilePostDetail, "postId" | "profileId" | "likeCount" | "caption" | "visibility" | "publicPreview"> & {
    liked?: boolean;
    saved?: boolean;
    locked?: boolean;
    checkFollowerAccess?: boolean;
    commentCount?: number;
  };
  profile: { username: string; displayName?: string };
  locked?: boolean;
  active?: boolean;
  shareUrl?: string;
};

type Panel = "options" | "report" | "comments" | "signin" | "share" | CommentTarget;
const count = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

function Action({ icon, label, caption, pressed, onClick, disabled }: {
  icon: ReactNode;
  label: string;
  caption?: string;
  pressed?: boolean;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      className={styles.action}
      onClick={onClick}
      type="button"
      aria-pressed={pressed}
      aria-label={label}
      title={label}
      disabled={disabled}
    >
      <span className={styles.icon} aria-hidden>{icon}</span>
      {caption && <span>{caption}</span>}
    </button>
  );
}

export function ActionRail(props: ActionProps) {
  const { account } = useAuth();
  const userId = account?.userId;
  const locked = Boolean(props.locked || props.post.locked || props.post.checkFollowerAccess);
  const preview = locked && postHeadline({ ...props.post, locked });
  const key = JSON.stringify([props.post.postId, userId, props.active, props.post.visibility, locked, preview]);
  return <Rail key={key} {...props} locked={locked} userId={userId} hasPreview={Boolean(preview)} />;
}

// A locked view never mounts private controls or subscribes to their cached
// counts. Switching access also resets any open discussion and pending panel.
function Reactions({ post, profile, active, userId, discussionLabel, setPanel, setNotice }:
  Pick<ActionProps, "post" | "profile"> & {
    active: boolean;
    userId?: string;
    discussionLabel: string;
    setPanel: (panel: "signin" | "comments") => void;
    setNotice: (message: string) => void;
  }) {
  const client = useQueryClient();
  const { postId } = post;
  const local = postId.startsWith("orbit-");
  const editorial = useEditorial(userId);
  const localPost = editorial.collection[postId];
  const saveKey = isSavedKey(userId, postId);
  const bookmark = useQuery({
    queryKey: saveKey,
    enabled: Boolean(active && !local && userId && post.saved === undefined),
    queryFn: ({ signal }) => socialApi.isSaved(postId, signal),
  });
  const saved = local ? Boolean(localPost?.saved) : (bookmark.data ?? post.saved ?? false);

  // Observe existing pages without fetching the discussion until opened.
  const { data: commentCount } = useQuery({
    queryKey: commentsKey(userId, postId),
    queryFn: skipToken,
    select: (data: InfiniteData<CommentPage>) => data.pages[0]?.commentCount,
  });
  const replies = local ? localPost?.comments?.length ?? 0 : commentCount ?? post.commentCount ?? 0;

  const likeKey = ["social", userId, "like", postId];
  const cached = useQuery<Pick<ProfilePostDetail, "likeCount" | "liked">>({
    queryKey: likeKey,
    queryFn: skipToken,
  });
  const liked = local ? Boolean(localPost?.liked) : (cached.data?.liked ?? post.liked ?? false);
  const likes = local ? Number(liked) : (cached.data?.likeCount ?? post.likeCount);

  const like = useMutation({
    mutationFn: async () => {
      if (local) {
        editorial.update(postId, { liked: !liked });
        if (!liked && !userId) setNotice("Liked as a guest in this browser");
        return;
      }
      const next = await setPostLike(profile.username, postId, !liked);
      client.setQueryData(likeKey, next);
      client.setQueryData<ProfilePostDetail>(
        [...postDetailQueryKey(profile.username, postId), userId],
        detail => detail && { ...detail, ...next },
      );
    },
    onError: error => setNotice(error.message),
  });

  const save = useMutation({
    mutationFn: async () => {
      if (local) {
        editorial.update(postId, { saved: !saved });
      } else {
        const result = await socialApi.save(postId, !saved);
        client.setQueryData(saveKey, result.saved);
        void client.invalidateQueries({ queryKey: savedKey(userId) });
      }
      const confirmation = userId ? "Saved in this browser" : "Saved as a guest in this browser";
      setNotice(saved ? "Removed from saved" : local ? confirmation : "Post saved");
    },
    onError: error => setNotice(error.message),
  });

  function interact(action: () => void) {
    if (!local && !userId) setPanel("signin");
    else action();
  }

  const heart = like.isPending && !local ? !liked : liked;
  const marked = save.isPending && !local ? !saved : saved;
  return (
    <>
      <Action
        icon={<Heart fill={heart ? "currentColor" : "none"} />}
        caption={likes ? count.format(likes) : "Like"}
        label={heart ? "Unlike post" : "Like post"}
        pressed={heart}
        disabled={like.isPending}
        onClick={() => interact(() => like.mutate())}
      />
      <Action
        icon={<MessageCircle />}
        caption={replies ? count.format(replies) : local ? "Notes" : "Reply"}
        label={discussionLabel}
        onClick={() => interact(() => setPanel("comments"))}
      />
      <Action
        icon={<Bookmark fill={marked ? "currentColor" : "none"} />}
        caption={marked ? "Saved" : "Save"}
        label={marked ? "Remove from saved" : "Save post"}
        pressed={marked}
        disabled={save.isPending || bookmark.isFetching}
        onClick={() => interact(() => save.mutate())}
      />
    </>
  );
}

function lockedHint(post: ActionProps["post"]) {
  if (post.checkFollowerAccess) return "Checking access…";
  if (post.visibility === "FOLLOWERS") return "Followers can like, reply and save";
  if (post.visibility === "MEMBERS") return "Members can like, reply and save";
  return "Sign in to like, reply and save";
}

function Rail({ post, profile, active = true, locked = post.locked, shareUrl, userId, hasPreview }:
  ActionProps & { userId?: string; hasPreview: boolean }) {
  const [panel, setPanel] = useState<Panel>();
  const [notice, setNotice] = useState("");
  // Closing a sheet to look at the photo keeps the draft. Switching the
  // active post, account or access remounts this rail and drops the text.
  const [edited, setEdited] = useState<string>();
  const { postId } = post;
  const url = shareUrl ?? postLink(profile.username, postId);
  const local = postId.startsWith("orbit-");
  const reportLabel = hasPreview ? "Report preview" : "Report post";
  const discussionLabel = local ? (userId ? "Your notes" : "Guest notes") : "Comments";

  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => setNotice(""), 2400);
    return () => clearTimeout(id);
  }, [notice]);

  async function share() {
    const href = new URL(url, window.location.origin).href;
    try {
      if (navigator.share) {
        await navigator.share({ title: "@" + profile.username + " on Orbit", url: href });
      } else {
        await navigator.clipboard.writeText(href);
        setNotice("Link copied");
      }
    } catch (error) {
      if (!(error instanceof Error && error.name === "AbortError")) setPanel("share");
    }
  }

  return (
    <div className={styles.rail} role="group" aria-label="Post actions" data-locked={locked || undefined}>
      {locked ? (
        <span className={styles.guidance}>
          {notice ? <><Check size={16} aria-hidden /><span role="status">{notice}</span></> :
            <><LockKeyhole size={15} aria-hidden />{lockedHint(post)}</>}
        </span>
      ) : (
        <Reactions
          post={post}
          profile={profile}
          active={active}
          userId={userId}
          discussionLabel={discussionLabel}
          setPanel={setPanel}
          setNotice={setNotice}
        />
      )}
      <Action icon={<Forward />} caption="Share" label="Share post" onClick={share} />
      <Action icon={<Ellipsis />} label="More options" onClick={() => setPanel("options")} />
      {!locked && notice && !panel && <span className={styles.notice} role="status">{notice}</span>}
      {panel && active && (
        <Sheet
          title={typeof panel === "object" ? "Report comment" : {
            options: "Post options",
            report: reportLabel,
            share: "Share post",
            signin: "Sign in to continue",
            comments: discussionLabel,
          }[panel]}
          close={() => setPanel(undefined)}
        >
          {panel === "signin" && (
            <div className={sheet.body}>
              <p>{hasPreview ? "Sign in to report this public preview." : "Sign in to like, save and comment on creator posts."}</p>
              <a className={sheet.primary} href={signInLink(url)}>Sign in</a>
            </div>
          )}
          {(panel === "comments" || typeof panel === "object") && (
            <Comments
              postId={postId}
              username={profile.username}
              userId={userId}
              edited={edited}
              setEdited={setEdited}
              report={panel === "comments" ? undefined : panel}
              onReport={target => setPanel(target ?? "comments")}
            />
          )}
          {(panel === "share" || panel === "options") && (
            <PostOptions
              profileId={post.profileId}
              username={profile.username}
              local={local}
              shareUrl={url}
              share={share}
              canShare={typeof navigator.share === "function"}
              reportLabel={!local && (!locked || hasPreview) ? reportLabel : undefined}
              report={() => setPanel(userId ? "report" : "signin")}
            />
          )}
          {panel === "report" && <ReportContent postId={postId} preview={hasPreview} />}
        </Sheet>
      )}
    </div>
  );
}
