import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { BookOpen } from "lucide-react";
import { Modal } from "@/app/modal";
import { mediaExpiresAt } from "@/features/profile/media-refresh";
import type { ProfilePostDetail } from "@/features/profile/profile-data";
import styles from "./post-feed.module.css";

// The viewer renews the active post. If that request is still pending when
// the current grant expires, remove both the excerpt and any open dialog.
export function PostCaption({ post }: { post: ProfilePostDetail }) {
  const expires = mediaExpiresAt(post);
  const subscribe = useCallback((notify: () => void) => {
    if (!Number.isFinite(expires)) return () => {};
    let timer: number;
    function schedule() {
      const remaining = expires - Date.now();
      if (remaining <= 0) notify();
      else timer = window.setTimeout(schedule, Math.min(remaining, 2_147_483_647));
    }
    schedule();
    return () => clearTimeout(timer);
  }, [expires]);
  const expired = useSyncExternalStore(subscribe, () => Date.now() >= expires, () => true);
  return expired ? null : <Caption text={post.caption} />;
}

function Caption({ text }: { text: string }) {
  const frame = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [clipped, setClipped] = useState(false);
  const [open, setOpen] = useState(false);

  function close() {
    setOpen(false);
    requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
  }

  useLayoutEffect(() => {
    const box = frame.current!;
    // The text can reflow after the display font loads, even if the
    // available height stays fixed. Measure both sides of the clip.
    const observer = new ResizeObserver(() => setClipped(box.scrollHeight > box.clientHeight));
    observer.observe(box);
    observer.observe(box.firstElementChild!);
    return () => observer.disconnect();
  }, []);
  return (
    <>
      <div ref={frame} className={styles.caption}><p dir="auto">{text}</p></div>
      {(clipped || open) && (
        <button type="button" ref={trigger} className={styles.readCaption} aria-haspopup="dialog" onClick={() => setOpen(true)}>
          <BookOpen size={16} aria-hidden /> Read full caption
        </button>
      )}
      {open && (
        <Modal title="Caption" dismissOnBackdrop onClose={close}>
          <div className={styles.fullCaption} role="region" aria-label="Full caption" tabIndex={0} dir="auto">
            {text}
          </div>
        </Modal>
      )}
    </>
  );
}
