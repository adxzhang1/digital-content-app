import { useEffect, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import { bindPlaybackIntent } from "@/features/post-feed/bind-video-playback";
import styles from "./home.module.css";

// Original clips ship as small, public, silent files. Creator media always
// goes through the signed HLS player instead.
export function OriginalClip({ src, poster, cover }: {
  src: string; poster?: string; cover: boolean;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const playback = useRef<ReturnType<typeof bindPlaybackIntent> | null>(null);
  const [paused, setPaused] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const events = new AbortController();
    const autoplay = !matchMedia("(prefers-reduced-motion: reduce)").matches;
    playback.current = bindPlaybackIntent(node, events.signal, autoplay);
    playback.current.start();
    return () => {
      playback.current = null;
      events.abort();
    };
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
        void playback.current?.setPlaying(video.paused).catch(() => setError(true));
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
