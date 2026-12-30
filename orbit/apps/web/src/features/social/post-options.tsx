import type { Reason } from "@digital-content/core/moderation";
import { useMutation } from "@tanstack/react-query";
import { Bookmark, Check, Copy, Flag, Orbit, Share2, Volume2, VolumeX } from "lucide-react";
import { useId, useState } from "react";
import { useAuth } from "@/features/auth/auth-provider";
import { useMutedCreators } from "./muted-creators";
import { socialApi } from "./social-api";
import styles from "./sheet.module.css";

type OptionsProps = {
  profileId: string;
  username: string;
  local: boolean;
  shareUrl: string;
  report: () => void;
  reportLabel?: string;
  share: () => void;
  canShare: boolean;
};

export function PostOptions({ profileId, username, local, shareUrl, report, reportLabel, share, canShare }: OptionsProps) {
  const [copy, setCopy] = useState<"ready" | "copied" | "failed">("ready");
  const [error, setError] = useState("");
  const hint = useId();
  const { account } = useAuth();
  const { muted, mute, unmute } = useMutedCreators(account?.userId);
  const hidden = muted.has(profileId);
  const url = new URL(shareUrl, window.location.origin).href;

  function toggleMute() {
    try {
      if (hidden) unmute(profileId);
      else mute(profileId, username);
      setError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Couldn’t change muted creators.");
    }
  }

  return (
    <div className={styles.body}>
      <div className={styles.copy}>
        <input readOnly aria-label="Post link" value={url} onFocus={e => e.target.select()} />
        <button
          type="button"
          aria-label="Copy post link"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(url);
              setCopy("copied");
            } catch {
              setCopy("failed");
            }
          }}
        >
          {copy === "copied" ? <Check size={19} aria-hidden /> : <Copy size={19} aria-hidden />}
        </button>
      </div>
      {copy !== "ready" && (
        <p role="status">{copy === "copied" ? "Link copied." : "Select the link above to copy it."}</p>
      )}
      {canShare && <button className={styles.row} onClick={share}><Share2 size={18} aria-hidden />Share post</button>}
      <a className={styles.row} href={"/orbits/?" + (local ? "original" : "add") + "=" + encodeURIComponent(username)}>
        <Orbit size={18} aria-hidden />Add creator to an orbit
      </a>
      <a className={styles.row} href="/saved/"><Bookmark size={18} aria-hidden />View saved posts</a>
      {account?.profileId !== profileId && (
        <>
          {reportLabel && (
            <button className={styles.row} onClick={report}><Flag size={18} aria-hidden />{reportLabel}</button>
          )}
          <button type="button" className={styles.row} aria-describedby={hint} onClick={toggleMute}>
            {hidden ? <Volume2 size={18} aria-hidden /> : <VolumeX size={18} aria-hidden />}
            {hidden ? "Unmute" : "Mute"} @{username}
          </button>
          {error && <p className={styles.error} role="alert">{error}</p>}
          <p id={hint}>Hide posts in Spotlight and Following on this device. Manage muted creators in More.</p>
        </>
      )}
      {local && <p>Likes, saves and notes on Orbit Originals stay in this browser.</p>}
    </div>
  );
}

const reasons: Record<Reason, string> = {
  spam: "Spam or scams",
  harassment: "Harassment or hate",
  unsafe: "Unsafe or inappropriate content",
  rights: "Copyright or privacy concerns",
  other: "Something else",
};

export type CommentTarget = { commentId: string; username: string };

export function ReportContent({ postId, comment, preview, back }: {
  postId: string;
  comment?: CommentTarget;
  preview?: boolean;
  back?: () => void;
}) {
  const [reason, setReason] = useState("");
  const report = useMutation({
    mutationFn: () => comment
      ? socialApi.reportComment(postId, reason, comment.commentId)
      : socialApi.reportPost(postId, reason, preview ? "preview" : "post"),
  });
  const returnToThread = back && (
    <button type="button" className={styles.row} disabled={report.isPending} onClick={back}>Back to comments</button>
  );
  if (report.isSuccess) {
    return (
      <div className={styles.empty} role="status">
        <Check size={28} aria-hidden />
        <strong>Report received</strong>
        <p>{comment
          ? "If you’ve already reported this comment, we keep your first report."
          : "If you’ve already reported this post or its preview, we keep your first report."}</p>
        <p>For a different concern, include the post link in a{" "}
          <a href="/help/?category=SAFETY">Safety and privacy</a> request.
        </p>
        {returnToThread}
      </div>
    );
  }
  return (
    <form className={styles.body} onSubmit={event => {
      event.preventDefault();
      if (reason && !report.isPending) report.mutate();
    }}>
      <p>{comment ? "What’s wrong with this comment by @" + comment.username + "?" :
        preview ? "What’s wrong with this public preview?" : "What’s wrong with this post?"}</p>
      {Object.entries(reasons).map(([key, label]) => (
        <label key={key} className={styles.row}>
          <input
            name="reason"
            type="radio"
            value={key}
            checked={reason === key}
            onChange={() => setReason(key)}
          />
          {label}
        </label>
      ))}
      {report.error && <p role="alert" className={styles.error}>{report.error.message}</p>}
      <button className={styles.primary} type="submit" disabled={!reason || report.isPending}>
        {report.isPending ? "Sending…" : "Submit report"}
      </button>
      {returnToThread}
    </form>
  );
}
