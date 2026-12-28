"use client";

import { ChevronLeft, ChevronRight, ImageOff, Play } from "lucide-react";
import { useEffect, useRef, useState, type HTMLAttributes } from "react";
import type HlsPlayer from "hls.js";
import { createPlaybackLoader, playbackResource } from "../post-feed/hls-authorization";
import styles from "./review-media.module.css";

export type ReviewMediaItem = {
  type: "IMAGE" | "VIDEO";
  url?: string;
  hlsUrl?: string;
};

// Only accept our same-origin fixtures and the CloudFront distribution URLs
// issued by the media signer. Never pass credentials or other schemes to a tag.
function reviewSource(value?: string) {
  if (!value?.trim() || typeof window === "undefined") return;
  try {
    const url = new URL(value, window.location.origin);
    if (url.username || url.password || !["http:", "https:"].includes(url.protocol)) return;
    const cloudFront = url.protocol === "https:" && /^d[a-z0-9]+\.cloudfront\.net$/.test(url.host);
    if (url.origin === window.location.origin || cloudFront) return url.href;
  } catch {
    // Do not surface parser errors containing a signed URL.
  }
}

function Unavailable() {
  return (
    <p role="alert" className={styles.message}>
      <ImageOff size={24} aria-hidden="true" />
      Media unavailable. Use Reload media to try again.
    </p>
  );
}

type Move = (step: -1 | 1) => void;

// Listen only on the currently visible photo. Leave native scrolling, zoom
// and pinch gestures alone, and never carry a touch across review changes.
function usePhotoSwipe(move?: Move): HTMLAttributes<HTMLImageElement> {
  const start = useRef<{ id: number; x: number; y: number } | null>(null);
  if (!move) return {};
  const zoomed = () => (window.visualViewport?.scale ?? 1) > 1.05;
  return {
    onTouchStart({ touches }) {
      const point = touches[0];
      start.current = touches.length === 1 && !zoomed()
        ? { id: point.identifier, x: point.clientX, y: point.clientY } : null;
    },
    onTouchMove({ touches }) {
      const origin = start.current;
      if (!origin) return;
      const point = touches[0];
      if (touches.length !== 1 || point.identifier !== origin.id) {
        start.current = null;
        return;
      }
      const dy = Math.abs(point.clientY - origin.y);
      if (dy > 12 && dy > Math.abs(point.clientX - origin.x)) start.current = null;
    },
    onTouchCancel() { start.current = null; },
    onTouchEnd({ touches, changedTouches }) {
      const origin = start.current;
      start.current = null;
      const point = changedTouches[0];
      if (!origin || touches.length || changedTouches.length !== 1 || point.identifier !== origin.id || zoomed()) return;
      const dx = point.clientX - origin.x;
      const dy = point.clientY - origin.y;
      if (Math.abs(dx) >= Math.max(44, 1.5 * Math.abs(dy))) move(dx < 0 ? 1 : -1);
    },
  };
}

function Photo({ src, label, move }: { src: string; label: string; move?: Move }) {
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const swipe = usePhotoSwipe(move);
  if (status === "error") return <Unavailable />;
  return (
    <>
      {status === "loading" && <p className={styles.message} role="status">Loading photo…</p>}
      {/* A signed, short-lived URL must not go through an image optimizer. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        {...swipe}
        src={src}
        alt={label}
        referrerPolicy="no-referrer"
        draggable={false}
        hidden={status === "loading"}
        onLoad={() => setStatus("ready")}
        onError={() => setStatus("error")}
      />
    </>
  );
}

type PlaybackState = "idle" | "loading" | "ready" | "error";

// Called directly from the reviewer's click so Safari retains the user gesture.
function startVideo(video: HTMLVideoElement, url: string, update: (state: PlaybackState) => void) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let player: HlsPlayer | undefined;

  function stop() {
    if (signal.aborted) return;
    lifetime.abort();
    video.pause();
    player?.destroy();
    player = undefined;
    video.removeAttribute("src");
    video.load();
  }

  function fail() {
    if (signal.aborted) return;
    stop();
    update("error");
  }

  function hide() {
    stop();
    update("idle");
  }

  function play() {
    if (signal.aborted) return;
    void video.play().catch(error => {
      if (signal.aborted) return;
      // Some browsers need another tap after the asynchronous player import.
      if (error?.name === "NotAllowedError" || (error?.name === "AbortError" && video.paused)) update("ready");
      else fail();
    });
  }

  async function attach() {
    if (video.canPlayType("application/vnd.apple.mpegurl")) {
      video.src = url;
      play();
      return;
    }
    const { default: Hls } = await import("hls.js");
    if (signal.aborted) return;
    if (!Hls.isSupported()) return fail();

    // Constrain requests to the signed stream folder. Only the parent's
    // explicit Reload media action can issue new review credentials.
    const { loader } = createPlaybackLoader(
      Hls.DefaultConfig.loader, url, async () => { throw new Error("Reload required"); }, signal, fail
    );
    player = new Hls({ loader, debug: false });
    player.on(Hls.Events.ERROR, (_, data) => { if (data.fatal) fail(); });
    player.once(Hls.Events.MANIFEST_PARSED, play);
    player.loadSource(playbackResource(url));
    player.attachMedia(video);
  }

  document.addEventListener("visibilitychange", () => { if (document.hidden) hide(); }, { signal });
  document.addEventListener("orbit:dialogchange", () => {
    if (document.querySelector("dialog[open]")) video.pause();
  }, { signal });
  window.addEventListener("pagehide", hide, { signal });
  video.addEventListener("error", fail, { signal });
  video.addEventListener("loadedmetadata", () => update("ready"), { signal });
  update("loading");
  void attach().catch(fail);
  return stop;
}

function Video({ src, poster }: { src: string; poster?: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const stop = useRef<() => void>(undefined);
  const [state, setState] = useState<PlaybackState>("idle");
  useEffect(() => () => stop.current?.(), []);

  if (state === "error") return <Unavailable />;
  return (
    <>
      <video
        ref={video}
        aria-label="Video for review"
        poster={poster}
        controls={state === "ready"}
        controlsList="nodownload noremoteplayback"
        disablePictureInPicture
        disableRemotePlayback
        playsInline
        preload="none"
      />
      {state === "idle" && (
        <button
          type="button"
          className={styles.play}
          onClick={() => {
            if (!document.hidden && video.current) stop.current = startVideo(video.current, src, setState);
          }}
        >
          <Play size={18} fill="currentColor" aria-hidden="true" />
          Play video
        </button>
      )}
      {state === "loading" && <p className={styles.loading} role="status">Loading video…</p>}
    </>
  );
}

export function ReviewMedia({ items }: { items: ReviewMediaItem[] }) {
  const [selected, setSelected] = useState(0);
  const index = selected < items.length ? selected : 0;
  const item = items[index];
  if (!item) return <Unavailable />;
  const image = reviewSource(item.url);
  const stream = item.type === "VIDEO" ? reviewSource(item.hlsUrl) : undefined;
  const label = `${item.type === "IMAGE" ? "Photo" : "Video"} ${index + 1} of ${items.length}`;
  const photos = items.length > 1 && items.every(entry => entry.type === "IMAGE");
  const move: Move = step => {
    if (items[index + step]) setSelected(index + step);
  };

  return (
    <div className={styles.inspector} role="group" aria-label="Media for review">
      <div className={styles.frame} onContextMenu={event => event.preventDefault()}>
        {item.type === "IMAGE" && image ? (
          <Photo key={image} src={image} label={label} move={photos ? move : undefined} />
        ) : stream ? (
          <Video key={stream} src={stream} poster={image} />
        ) : <Unavailable />}
      </div>
      {items.length > 1 && (
        <div className={styles.controls}>
          <button type="button" aria-label="Previous photo" disabled={!index} onClick={() => move(-1)}>
            <ChevronLeft size={20} aria-hidden="true" />
          </button>
          <span aria-live="polite" aria-atomic="true">{label}</span>
          <button type="button" aria-label="Next photo" disabled={index === items.length - 1} onClick={() => move(1)}>
            <ChevronRight size={20} aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
