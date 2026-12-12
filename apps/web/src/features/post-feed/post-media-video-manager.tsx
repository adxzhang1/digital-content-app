"use client";

import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import Hls from "hls.js";
import styles from "./post-feed.module.css";
import {
  VideoControlButton,
  type VideoDimensions,
} from "./post-media-video-controls";
import type { ReactNode } from "react";

export type ActiveVideo = {
  hlsUrl: string;
  mediaItemId: string;
  postId: string;
};

const PostMediaVideoReadyContext = createContext<string | null | undefined>(
  undefined,
);
const PostMediaVideoHostContext = createContext<
  ((postId: string, host: HTMLDivElement | null) => void) | null
>(null);

export function usePostMediaVideo() {
  const readyVideoItemId = useContext(PostMediaVideoReadyContext);

  if (readyVideoItemId === undefined) {
    throw new Error(
      "usePostMediaVideo must be used inside PostMediaVideoManager.",
    );
  }

  return { readyVideoItemId };
}

function useVideoHostRegistration() {
  const registerVideoHost = useContext(PostMediaVideoHostContext);

  if (!registerVideoHost) {
    throw new Error("VideoHost must be used inside PostMediaVideoManager.");
  }

  return registerVideoHost;
}

export function PostMediaVideoManager({
  activeVideo,
  children,
  isImageCover,
}: {
  activeVideo: ActiveVideo | null;
  children: ReactNode;
  isImageCover: boolean;
}) {
  const [readyVideoItemId, setReadyVideoItemId] = useState<string | null>(null);
  const [videoHosts, setVideoHosts] = useState(
    () => new Map<string, HTMLDivElement>(),
  );

  const registerVideoHost = useCallback(
    (postId: string, host: HTMLDivElement | null) => {
      setVideoHosts((currentHosts) => {
        const nextHosts = new Map(currentHosts);

        if (host) {
          nextHosts.set(postId, host);
        } else {
          nextHosts.delete(postId);
        }

        return nextHosts;
      });
    },
    [],
  );
  const activeHost = activeVideo
    ? (videoHosts.get(activeVideo.postId) ?? null)
    : null;

  return (
    <PostMediaVideoHostContext.Provider value={registerVideoHost}>
      <PostMediaVideoReadyContext.Provider value={readyVideoItemId}>
        {children}
        <VideoManager
          activeHost={activeHost}
          activeVideo={activeVideo}
          isImageCover={isImageCover}
          onReadyVideoItemChange={setReadyVideoItemId}
        />
      </PostMediaVideoReadyContext.Provider>
    </PostMediaVideoHostContext.Provider>
  );
}

export const VideoHost = memo(function VideoHost({
  postId,
}: {
  postId: string;
}) {
  const registerVideoHost = useVideoHostRegistration();
  const handleHostChange = useCallback(
    (host: HTMLDivElement | null) => {
      registerVideoHost(postId, host);
    },
    [postId, registerVideoHost],
  );

  return <div className={styles.videoHost} ref={handleHostChange} />;
});

// Manages one reusable video node to avoid play rejections from remounting videos.
const VideoManager = memo(function VideoManager({
  activeHost,
  activeVideo,
  isImageCover,
  onReadyVideoItemChange,
}: {
  activeHost: HTMLDivElement | null;
  activeVideo: ActiveVideo | null;
  isImageCover: boolean;
  onReadyVideoItemChange: (itemId: string | null) => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const parkingHostRef = useRef<HTMLDivElement | null>(null);
  const hostedActiveVideo = activeVideo && activeHost ? activeVideo : null;
  const activeVideoUrl = activeVideo?.hlsUrl;
  const activeMediaItemId = activeVideo?.mediaItemId;
  const [readySource, setReadySource] = useState<{
    mediaItemId: string;
    videoUrl: string;
  } | null>(null);
  const [videoDimensions, setVideoDimensions] =
    useState<VideoDimensions | null>(null);
  const isVideoReady = Boolean(
    activeMediaItemId &&
      activeVideoUrl &&
      readySource?.mediaItemId === activeMediaItemId &&
      readySource.videoUrl === activeVideoUrl,
  );

  useLayoutEffect(() => {
    if (!videoRef.current) {
      const video = document.createElement("video");
      video.playsInline = true;
      video.preload = "metadata";
      videoRef.current = video;
    }

    return () => {
      videoRef.current?.remove();
      videoRef.current = null;
    };
  }, []);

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

  // Report when this exact media item is ready to play.
  useEffect(() => {
    onReadyVideoItemChange(
      isVideoReady && activeMediaItemId ? activeMediaItemId : null,
    );
  }, [activeMediaItemId, isVideoReady, onReadyVideoItemChange]);

  const lastPlayback = useRef<{
    id: string;
    time: number;
    paused: boolean;
  } | null>(null);

  useEffect(() => {
    const video = videoRef.current;
    const mediaItemId = activeMediaItemId;
    const videoUrl = activeVideoUrl;
    if (!video) return;

    setReadySource(null);
    setVideoDimensions(null);
    if (!mediaItemId || !videoUrl) {
      lastPlayback.current = null;
      return;
    }

    // A new signature for the same item should preserve playback intent.
    const resume = lastPlayback.current?.id === mediaItemId ? lastPlayback.current : null;
    const events = new AbortController();
    const { signal } = events;
    const updateDimensions = () => {
      if (video.videoHeight) {
        setVideoDimensions({ height: video.videoHeight, width: video.videoWidth });
      }
    };
    const reveal = () => {
      if (!signal.aborted) setReadySource({ mediaItemId, videoUrl });
    };

    video.addEventListener("resize", updateDimensions, { signal });
    video.addEventListener("loadedmetadata", () => {
      updateDimensions();
      if (resume && resume.time > 0 && resume.time < video.duration) {
        video.currentTime = resume.time;
      }
      if (!resume?.paused) void video.play().catch(() => {});
    }, { once: true, signal });

    // A paused video can decode a frame without firing a playing event.
    video.addEventListener("loadeddata", () => {
      if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(reveal);
      else reveal();
    }, { once: true, signal });

    let hls: Hls | undefined;
    if (video.canPlayType("application/vnd.apple.mpegurl")) {
      video.src = videoUrl;
    } else if (Hls.isSupported()) {
      hls = new Hls();
      hls.loadSource(videoUrl);
      hls.attachMedia(video);
    }

    return () => {
      events.abort();
      lastPlayback.current = {
        id: mediaItemId,
        time: video.currentTime,
        paused: video.paused && video.readyState > 0,
      };
      video.pause();
      hls?.destroy();
      video.removeAttribute("src");
      video.load();
    };
  }, [activeMediaItemId, activeVideoUrl]);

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
            <VideoControlButton
              videoDimensions={videoDimensions}
              videoRef={videoRef}
            />,
            activeHost,
          )
        : null}
    </>
  );
});
