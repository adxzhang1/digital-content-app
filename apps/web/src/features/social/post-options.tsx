import { useMutation } from "@tanstack/react-query";
import { Bookmark, Check, Copy, Flag, Orbit, Share2 } from "lucide-react";
import { useState } from "react";
import { socialApi } from "./social-api";
import styles from "./sheet.module.css";

type OptionsProps = {
  username: string;
  local: boolean;
  shareUrl: string;
  report: () => void;
  showReport: boolean;
  share: () => void;
  canShare: boolean;
};

export function PostOptions({ username, local, shareUrl, report, showReport, share, canShare }: OptionsProps) {
  const [copy, setCopy] = useState<"ready" | "copied" | "failed">("ready");
  const url = new URL(shareUrl, window.location.origin).href;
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
      {showReport && (
        <button className={styles.row} onClick={report}><Flag size={18} aria-hidden />Report post</button>
      )}
      {local && <p>Your likes, saves and notes on Orbit Originals stay on this device.</p>}
    </div>
  );
}

const reasons = {
  spam: "Spam or scams",
  harassment: "Harassment or hate",
  unsafe: "Unsafe or inappropriate content",
  rights: "Copyright or privacy concerns",
  other: "Something else",
};

export function ReportPost({ postId }: { postId: string }) {
  const [reason, setReason] = useState("");
  const report = useMutation({ mutationFn: () => socialApi.report(postId, reason) });
  if (report.isSuccess) {
    return (
      <div className={styles.empty} role="status">
        <Check size={28} aria-hidden />
        <strong>Report received</strong>
        <p>Thanks for helping keep the community safe.</p>
      </div>
    );
  }
  return (
    <form className={styles.body} onSubmit={event => {
      event.preventDefault();
      if (reason && !report.isPending) report.mutate();
    }}>
      <p>What’s wrong with this post?</p>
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
    </form>
  );
}
