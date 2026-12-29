import { commentLimit } from "@digital-content/core/posts";
import { skipToken, useInfiniteQuery, useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUp, Flag, MessageCircle, Trash2 } from "lucide-react";
import { useId, useRef, useState } from "react";
import { useAuth } from "@/features/auth/auth-provider";
import { avatarInitial } from "@/features/profile/avatar-initial";
import { denyViewerPosts, PostAccessDenied, revokePostAccess } from "@/features/profile/post-cache";
import { firebaseAuth } from "@/lib/firebase";
import { useEditorial } from "./editorial";
import { ReportContent, type CommentTarget } from "./post-options";
import { commentsKey, socialApi, SocialRequestError, type Comment } from "./social-api";
import styles from "./sheet.module.css";

type Submission = { body: string; requestId: string };
type Change = Submission | { deleteId: string };

function accessDenied(error: unknown): error is SocialRequestError {
  return error instanceof SocialRequestError && [401, 403, 404].includes(error.status);
}

export function Comments({ postId, username, userId, edited, setEdited, report, onReport }: {
  postId: string;
  username: string;
  userId?: string;
  edited?: string;
  setEdited: (value: string | undefined) => void;
  report?: CommentTarget;
  onReport: (target?: CommentTarget) => void;
}) {
  const { account, firebaseUser } = useAuth();
  const [confirm, setConfirm] = useState<string>();
  const local = postId.startsWith("orbit-");
  const guestAuthor = local && !userId ? "Guest" : undefined;
  const noteScope = useId();
  const feed = useRef<HTMLDivElement>(null);
  const editorial = useEditorial(userId);
  const queryKey = commentsKey(userId, postId);
  const client = useQueryClient();
  // An ambiguous submission survives closing the sheet in this tab. This
  // account-scoped cache is cleared on sign-out and never persisted.
  const pendingKey = ["social", userId, "pending-comment", postId];
  const { data: pending } = useQuery<Submission | null>({
    queryKey: pendingKey, queryFn: skipToken, gcTime: 5 * 60_000,
  });
  const draft = edited ?? pending?.body ?? "";
  const busy = useIsMutating({ mutationKey: pendingKey }) > 0;
  function discardDraft() {
    setEdited(undefined);
    if (!local) client.setQueryData(pendingKey, null);
  }
  const query = useInfiniteQuery({
    queryKey,
    queryFn: async ({ pageParam, signal }) => {
      try {
        return await socialApi.comments(postId, pageParam, signal);
      } catch (error) {
        if (!signal.aborted && userId && firebaseUser && firebaseAuth.currentUser === firebaseUser && accessDenied(error)) {
          discardDraft();
          // GET checks the post itself. A 404 hides both locks and removed
          // posts. Authentication and onboarding denials affect the session.
          if (error.status === 404) revokePostAccess(client, username, userId, { kind: "recheck", postId });
          else denyViewerPosts(client, userId, new PostAccessDenied());
        }
        throw error;
      }
    },
    enabled: !local && Boolean(userId),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page, _pages, _last, previous) =>
      page.nextCursor && !previous.includes(page.nextCursor) ? page.nextCursor : undefined,
    staleTime: 0,
  });
  // Recheck access before showing cached text. Waiting for the initial GET
  // also prevents its old empty result from masking a freshly committed reply.
  const ready = local || (query.isFetchedAfterMount && query.isSuccess);
  const comments = local
    ? editorial.collection[postId]?.comments ?? []
    : ready ? query.data?.pages.flatMap(page => page.comments) ?? [] : [];

  function changeNote(change: Change) {
    if ("deleteId" in change) {
      editorial.update(postId, { comments: comments.filter(c => c.commentId !== change.deleteId) });
      return;
    }
    const note: Comment = {
      body: change.body,
      createdAt: new Date().toISOString(),
      commentId: String(Date.now()),
      canDelete: true,
      displayName: "You",
    };
    editorial.update(postId, { comments: [note, ...comments] });
  }

  const mutation = useMutation({
    mutationKey: pendingKey,
    gcTime: 0,
    mutationFn: async (change: Change) => {
      // A sign-in or sign-out from another tab can precede the React update.
      if (firebaseAuth.currentUser?.uid !== firebaseUser?.uid || account?.userId !== userId) {
        throw new Error("Your account changed. Open the post again.");
      }
      if (local) return changeNote(change);
      if ("deleteId" in change) return socialApi.deleteComment(postId, change.deleteId);
      client.setQueryData(pendingKey, change);
      return socialApi.comment(postId, change.body, change.requestId);
    },
    onSuccess: async (_, change) => {
      setConfirm(undefined);
      if ("body" in change) {
        discardDraft();
        feed.current?.scrollTo({ top: 0 });
      }
      if (!local) await client.invalidateQueries({ queryKey });
    },
    onError: async (error, change) => {
      if (accessDenied(error)) {
        // A concurrent deletion can remove just this reply. Keep the
        // writer's unrelated draft until the discussion GET checks access.
        if (error.status !== 404 || !("deleteId" in change)) discardDraft();
        client.setQueryData(queryKey, { pages: [{ comments: [], commentCount: 0 }], pageParams: [undefined] });
        await client.invalidateQueries({ queryKey });
      }
    },
  });
  const noun = local ? "note" : "comment";
  const error = mutation.error || query.error;

  if (report) {
    return <ReportContent postId={postId} comment={report} back={() => onReport()} />;
  }

  return (
    <>
      {local && <p className={styles.info} id={noteScope}>
        {userId ? "These notes stay in this browser under your account." :
          "Anyone using this browser while signed out can read these notes."}
      </p>}
      <div className={styles.comments} ref={feed}>
        {!ready && !query.isError && <p role="status">Loading comments…</p>}
        {!comments.length && ready && !query.hasNextPage && (
          <div className={styles.empty}>
            <MessageCircle size={32} aria-hidden />
            <strong>{local ? "No notes yet" : "No comments yet"}</strong>
            <p>{local ? "Save a thought for later." : "Be the first to leave a comment."}</p>
          </div>
        )}
        {comments.map(item => (
          <article className={styles.comment} key={item.commentId}>
            <div className={styles.initial} aria-hidden>{avatarInitial(guestAuthor ?? item.displayName, item.username)}</div>
            <div>
              {item.username ? (
                <a href={"/profiles/" + encodeURIComponent(item.username) + "/"}>@{item.username}</a>
              ) : <strong>{guestAuthor ?? item.displayName}</strong>}
              <time dateTime={item.createdAt}>
                {new Date(item.createdAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
              </time>
              <p>{item.body}</p>
              {confirm === item.commentId && (
                <div className={styles.confirm}>
                  <button disabled={busy} onClick={() => mutation.mutate({ deleteId: item.commentId })}>
                    Delete {noun}
                  </button>
                  <button disabled={busy} onClick={() => setConfirm(undefined)}>Cancel</button>
                </div>
              )}
            </div>
            <div className={styles.commentActions}>
              {!local && item.username && item.username !== account?.username && (
                <button
                  type="button"
                  aria-label={"Report comment by @" + item.username}
                  title="Report comment"
                  onClick={() => onReport({ commentId: item.commentId, username: item.username! })}
                  disabled={busy}
                >
                  <Flag size={16} aria-hidden />
                </button>
              )}
              {item.canDelete && (
                <button
                  type="button"
                  aria-label={"Delete " + noun}
                  onClick={() => setConfirm(item.commentId)}
                  disabled={busy}
                >
                  <Trash2 size={16} aria-hidden />
                </button>
              )}
            </div>
          </article>
        ))}
        {ready && query.hasNextPage && (
          <button className={styles.row} disabled={query.isFetching} onClick={() => void query.fetchNextPage()}>
            {query.isFetching ? "Loading…" : "Older comments"}
          </button>
        )}
      </div>
      {error && <p role="alert" className={styles.error}>{error.message}</p>}
      {query.isError && (
        <button className={styles.row} disabled={query.isFetching} onClick={() => void query.refetch()}>
          Try again
        </button>
      )}
      {ready && <form className={styles.composer} onSubmit={event => {
        event.preventDefault();
        const body = draft.trim();
        if (!body || busy || mutation.isPending) return;
        const requestId = pending?.body === body ? pending.requestId : crypto.randomUUID();
        mutation.mutate({ body, requestId });
      }}>
        <input
          type="text"
          autoComplete="off"
          placeholder={local ? "Add a note…" : "Add a comment…"}
          aria-label={"Add a " + noun}
          aria-describedby={local ? noteScope : undefined}
          maxLength={commentLimit}
          value={draft}
          readOnly={busy}
          onChange={event => setEdited(event.target.value)}
        />
        <button
          type="submit"
          aria-label={local ? "Save note" : "Post comment"}
          disabled={!draft.trim() || busy}
        >
          <ArrowUp size={20} aria-hidden />
        </button>
      </form>}
    </>
  );
}
