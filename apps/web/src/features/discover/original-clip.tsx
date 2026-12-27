import { useEffect, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import styles from "./home.module.css";

// Original clips ship as small, public, silent files. Creator media always
// goes through the signed HLS player instead.
export function OriginalClip({ src, poster, cover }: {
  src: string; poster?: string; cover: boolean;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const [paused, setPaused] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    let resume = !matchMedia("(prefers-reduced-motion: reduce)").matches;
    function autoPlay() {
      if (!node) return;
      if (document.hidden) {
        resume = !node.paused;
        node.pause();
      } else if (resume) void node.play().catch(() => {});
    }
    autoPlay();
    document.addEventListener("visibilitychange", autoPlay);
    return () => document.removeEventListener("visibilitychange", autoPlay);
  }, []);

  return (
    <button className={styles.clip} type="button" aria-label={paused ? "Play clip" : "Pause clip"}
      onClick={() => {
        const video = ref.current;
        if (!video) return;
        if (error) {
          video.load();
          setError(false);
        }
        if (video.paused) void video.play().catch(() => setError(true));
        else video.pause();
      }}>
      <video ref={ref} src={src} poster={poster} playsInline muted loop preload="none"
        style={{ objectFit: cover ? "cover" : "contain" }}
        onPlay={() => setPaused(false)} onPause={() => setPaused(true)} onError={() => setError(true)} />
      <span data-playing={!paused && !error}>
        {error ? "Retry video" : paused ? <Play fill="white" /> : <Pause fill="white" />}
      </span>
    </button>
  );
}
