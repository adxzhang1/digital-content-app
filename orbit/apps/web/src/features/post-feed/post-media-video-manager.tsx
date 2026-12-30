"use client";

import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import type HlsPlayer from "hls.js";
import { bindVideoPlayback } from "./bind-video-playback";
import { createPlaybackLoader, playbackResource } from "./hls-authorization";
import styles from "./post-feed.module.css";
import { VideoControls, type VideoDimensions } from "./post-media-video-controls";
import type { ReactNode } from "react";

export type ActiveVideo = {
  hlsUrl: string;
  renew: () => Promise<string>;
  mediaItemId: string;
  postId: string;
};

type Host = { postId: string; element: HTMLDivElement };

type PlaybackEngine =
  | { mode: "native" }
  | { mode: "managed"; Hls: typeof HlsPlayer }
  | { mode: "unsupported" };

// Keep the player library off the photo-only path. Browsers without Media
// Source Extensions can still use native HLS and the signed playlist URLs.
async function loadEngine(video: HTMLVideoElement): Promise<PlaybackEngine> {
  const canPlayNative = Boolean(video.canPlayType("application/vnd.apple.mpegurl"));
  if ("MediaSource" in window || "ManagedMediaSource" in window) {
    try {
      const { default: Hls } = await import("hls.js");
      if (Hls.isSupported()) return { mode: "managed", Hls };
    } catch {
      // Native playback can also recover from a failed chunk download.
    }
  }
  return { mode: canPlayNative ? "native" : "unsupported" };
}

const PostMediaVideoHostContext = createContext<
  ((host: Host | null) => void) | null
>(null);

export function PostMediaVideoManager({
  activeVideo,
  children,
  isImageCover,
}: {
  activeVideo: ActiveVideo | null;
  children: ReactNode;
  isImageCover: boolean;
}) {
  const [host, setHost] = useState<Host | null>(null);
  const activeHost = host && host.postId === activeVideo?.postId ? host.element : null;

  return (
    <PostMediaVideoHostContext.Provider value={setHost}>
      {children}
      <VideoManager
        activeHost={activeHost}
        activeVideo={activeVideo}
        isImageCover={isImageCover}
      />
    </PostMediaVideoHostContext.Provider>
  );
}

export function VideoHost({ postId }: { postId: string }) {
  const register = useContext(PostMediaVideoHostContext);
  const attach = useCallback((element: HTMLDivElement | null) => {
    register?.(element ? { postId, element } : null);
  }, [postId, register]);
  return <div className={styles.videoHost} ref={attach} />;
}

// Manages one reusable video node to avoid play rejections from remounting videos.
const VideoManager = memo(function VideoManager({
  activeHost,
  activeVideo,
  isImageCover,
}: {
  activeHost: HTMLDivElement | null;
  activeVideo: ActiveVideo | null;
  isImageCover: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const intentRef = useRef<ReturnType<typeof bindVideoPlayback> | null>(null);
  const parkingHostRef = useRef<HTMLDivElement | null>(null);
  const hostedActiveVideo = activeVideo && activeHost ? activeVideo : null;
  const activeVideoUrl = activeVideo?.hlsUrl;
  const activeMediaItemId = activeVideo?.mediaItemId;
  const [engine, setEngine] = useState<PlaybackEngine | null>(null);
  const native = engine?.mode === "native";
  const resource = useMemo(
    () => activeVideoUrl ? playbackResource(activeVideoUrl) : null,
    [activeVideoUrl],
  );
  const videoKey = JSON.stringify([activeVideo?.postId, activeMediaItemId, resource]);
  const source = native ? activeVideoUrl : resource;
  const playerKey = native ? JSON.stringify([videoKey, source]) : videoKey;
  const [readySource, setReadySource] = useState<string | null>(null);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const authorization = useRef<ReturnType<typeof createPlaybackLoader> | null>(null);
  const getActiveVideo = useEffectEvent(() => activeVideo);
  const [videoDimensions, setVideoDimensions] =
    useState<VideoDimensions | null>(null);
  const isVideoReady = readySource === playerKey;

  useLayoutEffect(() => {
    if (!videoRef.current) {
      const video = document.createElement("video");
      video.playsInline = true;
      video.muted = true;
      video.loop = true;
      video.preload = "auto";
      videoRef.current = video;
    }

    return () => {
      videoRef.current?.remove();
      videoRef.current = null;
    };
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !activeVideoUrl || engine) return;
    let canceled = false;
    void loadEngine(video).then(result => {
      if (!canceled) setEngine(result);
    });
    return () => { canceled = true; };
  }, [activeVideoUrl, engine]);

  // Move the video node into the active row host, or park it when unavailable.
  useLayoutEffect(() => {
    const video = videoRef.current;
    const parkingHost = parkingHostRef.current;
    const host = hostedActiveVideo ? activeHost : parkingHost;

    if (!video || !host || video.parentElement === host) {
      return;
    }

    host.appendChild(video);
  }, [activeHost, hostedActiveVideo]);

  const lastPlayback = useRef<{
    id: string;
    time: number;
    paused: boolean;
  } | null>(null);

  useLayoutEffect(() => {
    const video = videoRef.current;
    const playback = getActiveVideo();
    if (!video) return;

    setPlaybackError(null);
    setReadySource(null);
    setVideoDimensions(null);
    if (!engine || !playback || !source) {
      lastPlayback.current = null;
      return;
    }

    // A new signature for the same item should preserve playback intent.
    const resume = lastPlayback.current?.id === videoKey ? lastPlayback.current : null;
    const events = new AbortController();
    const { signal } = events;
    const intent = bindVideoPlayback(video, {
      signal,
      resume,
      onDimensions: setVideoDimensions,
      onReady: () => setReadySource(playerKey),
    });
    intentRef.current = intent;

    let hls: HlsPlayer | undefined;
    const fail = () => {
      if (signal.aborted) return;
      events.abort();
      hls?.stopLoad();
      setReadySource(null);
      setPlaybackError("Video unavailable. Reopen the post to try again.");
    };
    if (engine.mode === "native") {
      video.addEventListener("error", fail, { signal });
      video.src = source;
    } else if (engine.mode === "managed") {
      const { Hls } = engine;
      const access = createPlaybackLoader(
        Hls.DefaultConfig.loader, playback.hlsUrl, playback.renew, signal, fail
      );
      authorization.current = access;
      hls = new Hls({ loader: access.loader });
      hls.on(Hls.Events.ERROR, (_, data) => {
        if (data.fatal) fail();
      });
      hls.loadSource(source);
      hls.attachMedia(video);
    } else {
      fail();
    }

    return () => {
      authorization.current = null;
      lastPlayback.current = {
        id: videoKey,
        time: video.currentTime,
        paused: !intent.wantsPlayback,
      };
      intentRef.current = null;
      events.abort();
      hls?.destroy();
      video.removeAttribute("src");
      video.load();
    };
  }, [engine, playerKey, source, videoKey]);

  // Rotating a folder policy must not detach MediaSource or clear buffered data.
  useLayoutEffect(() => {
    if (activeVideoUrl) authorization.current?.update(activeVideoUrl);
  }, [activeVideoUrl]);

  const mediaClassName = isImageCover
    ? `${styles.mediaElement} ${styles.mediaElementCover}`
    : styles.mediaElement;
  const videoClassName =
    hostedActiveVideo
      ? `${mediaClassName} ${isVideoReady ? "" : styles.videoHiddenUntilReady}`
      : styles.parkedVideoElement;

  // Keep the imperatively managed video node visually in sync before paint.
  useLayoutEffect(() => {
    const video = videoRef.current;

    if (video) {
      video.className = videoClassName;
    }
  }, [videoClassName]);

  return (
    <>
      <div
        aria-hidden="true"
        className={styles.videoParkingHost}
        ref={parkingHostRef}
      />
      {hostedActiveVideo && activeHost
        ? createPortal(
            playbackError ? (
              <p className={styles.videoError} role="alert">{playbackError}</p>
            ) : engine ? (
              <VideoControls
                key={playerKey}
                videoDimensions={videoDimensions}
                videoRef={videoRef}
                onPlaybackChange={playing => void intentRef.current?.setPlaying(playing).catch(() => {})}
              />
            ) : null,
            activeHost,
          )
        : null}
    </>
  );
});
