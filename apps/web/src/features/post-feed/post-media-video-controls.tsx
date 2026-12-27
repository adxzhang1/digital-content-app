import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type RefObject } from "react";
import { LoaderCircle, Pause, Play, Volume2, VolumeX } from "lucide-react";
import styles from "./post-feed.module.css";

export type VideoDimensions = {
  height: number;
  width: number | null;
};

type VideoRef = RefObject<HTMLVideoElement | null>;

function paintSeek(input: HTMLInputElement) {
  input.style.setProperty("--progress", `${input.valueAsNumber / Number(input.max) * 100}%`);
}

// On a short loop, timeupdate alone can move the thumb a quarter of the
// screen at once. Follow decoded frames without re-rendering React per frame.
function useSeekBar(videoRef: VideoRef, duration: number, playing: boolean, dragging: boolean) {
  const ref = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    const video = videoRef.current;
    const input = ref.current;
    if (!video || !input || !duration || dragging) return;

    const paint = () => {
      input.valueAsNumber = video.currentTime;
      paintSeek(input);
    };
    paint();
    if (playing && video.requestVideoFrameCallback && duration < 120) {
      const render = () => {
        paint();
        frame = video.requestVideoFrameCallback(render);
      };
      let frame = video.requestVideoFrameCallback(render);
      return () => video.cancelVideoFrameCallback(frame);
    }
    video.addEventListener("timeupdate", paint);
    return () => video.removeEventListener("timeupdate", paint);
  }, [videoRef, duration, playing, dragging]);
  return ref;
}

function formatTime(time: number) {
  const seconds = Math.floor(time);
  const minutes = Math.floor(seconds / 60);
  const pad = (value: number) => String(value).padStart(2, "0");
  const prefix = minutes < 60 ? String(minutes) : `${Math.floor(minutes / 60)}:${pad(minutes % 60)}`;
  return `${prefix}:${pad(seconds % 60)}`;
}

// Reflect actual media state, including blocked autoplay, Safari suspending
// playback and controls changed by the operating system.
function useVideoState(videoRef: VideoRef) {
  const [state, setState] = useState({
    muted: true, paused: true, buffering: false, time: 0, duration: 0,
  });
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const events = new AbortController();
    const update = () => {
      setState({
        muted: video.muted,
        paused: video.paused,
        buffering: !video.paused && video.readyState < video.HAVE_FUTURE_DATA,
        time: video.currentTime,
        duration: Number.isFinite(video.duration) ? video.duration : 0,
      });
    };
    update();
    for (const name of [
      "play", "pause", "playing", "canplay", "waiting", "volumechange",
      "loadedmetadata", "durationchange", "timeupdate", "seeking", "seeked", "emptied",
    ]) video.addEventListener(name, update, { signal: events.signal });
    return () => events.abort();
  }, [videoRef]);

  return state;
}

export function VideoControls({
  onPlaybackChange,
  videoDimensions,
  videoRef,
}: {
  onPlaybackChange: (playing: boolean) => void;
  videoDimensions: VideoDimensions | null;
  videoRef: VideoRef;
}) {
  const { muted, paused, buffering, time, duration } = useVideoState(videoRef);
  const [preview, setPreview] = useState<number | null>(null);
  const seekBar = useSeekBar(videoRef, duration, !paused, preview !== null);
  const position = Math.min(preview ?? time, duration);
  const current = formatTime(position);
  const total = formatTime(Math.max(1, Math.round(duration)));

  function seek(value: number) {
    const video = videoRef.current;
    if (video && Number.isFinite(video.duration)) {
      video.currentTime = Math.max(0, Math.min(video.duration, value));
    }
  }

  // Start a drag anywhere along the track, even on browsers that only
  // let a native touch drag begin directly on the thumb.
  function scrub(event: PointerEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const { left, width } = input.getBoundingClientRect();
    input.valueAsNumber = Math.min(1, Math.max(0, (event.clientX - left) / width)) * duration;
    paintSeek(input);
    setPreview(input.valueAsNumber);
  }

  return (
    <>
      <button
        aria-label={paused ? "Play video" : "Pause video"}
        aria-busy={buffering}
        className={styles.videoOverlay}
        onClick={() => onPlaybackChange(paused)}
        type="button"
      >
        <span className={styles.videoControlIcon} data-visible={paused && !!videoDimensions}>
          {buffering ? <LoaderCircle aria-hidden className={styles.buffering} /> :
            paused ? <Play fill="currentColor" aria-hidden /> : <Pause fill="currentColor" aria-hidden />}
        </span>
      </button>

      <div className={styles.videoStatus}>
        <button
          type="button"
          className={styles.soundButton}
          aria-label={muted ? "Unmute video" : "Mute video"}
          onClick={() => {
            const video = videoRef.current;
            if (video) video.muted = !video.muted;
          }}
        >
          {muted ? <VolumeX size={18} aria-hidden /> : <Volume2 size={18} aria-hidden />}
        </button>
        {duration > 0 && (
          <span
            aria-hidden
            className={styles.videoTimestamp}
            title={videoDimensions?.width ? `${videoDimensions.width} × ${videoDimensions.height}` : undefined}
          >
            {current}
            <span> / {total}</span>
          </span>
        )}
      </div>

      {duration > 0 && (
        <input
          className={styles.videoSeek}
          type="range"
          aria-label="Seek video"
          aria-valuetext={`${current} of ${total}`}
          min={0}
          max={duration}
          step="any"
          defaultValue={0}
          ref={seekBar}
          // Keep dragging local so moving across a long video only requests
          // the destination segment. Keyboard and screen reader changes apply immediately.
          onPointerDown={event => {
            if (!event.isPrimary || event.button !== 0) return;
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            scrub(event);
          }}
          onInput={event => {
            paintSeek(event.currentTarget);
            if (preview === null) seek(event.currentTarget.valueAsNumber);
          }}
          onPointerMove={event => {
            if (event.currentTarget.hasPointerCapture(event.pointerId)) scrub(event);
          }}
          onPointerUp={event => {
            if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
            seek(event.currentTarget.valueAsNumber);
            setPreview(null);
          }}
          onLostPointerCapture={() => setPreview(null)}
          onKeyDown={event => {
            const forward = event.key === "ArrowRight" || event.key === "ArrowUp";
            if (!forward && event.key !== "ArrowLeft" && event.key !== "ArrowDown") return;
            event.preventDefault();
            const start = videoRef.current?.currentTime ?? position;
            seek(start + (forward ? 1 : -1) * Math.min(5, duration / 10));
          }}
        />
      )}
    </>
  );
}
