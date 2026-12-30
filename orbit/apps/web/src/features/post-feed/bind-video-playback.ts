type PlaybackOptions = {
  signal: AbortSignal;
  resume: { time: number; paused: boolean } | null;
  onDimensions: (size: { width: number; height: number }) => void;
  onReady: () => void;
};

// iOS may suspend the element before visibilitychange. Only an explicit
// playback control can tell us if a pause should survive an app switch.
export function bindPlaybackIntent(
  video: HTMLVideoElement,
  signal: AbortSignal,
  autoplay: boolean,
) {
  const page = video.ownerDocument;
  const blocked = () => page.hidden || page.documentElement?.hasAttribute("data-session-pending") ||
    Boolean(page.querySelector?.("dialog[open]"));
  let wanted = autoplay;
  let started = false;

  async function setPlaying(playing: boolean) {
    if (signal.aborted) return;
    wanted = playing;
    started = true;
    if (!playing) video.pause();
    else if (!blocked()) await video.play();
  }

  function start() {
    // If autoplay is blocked the viewer can still start with a tap.
    if (wanted) void setPlaying(true).catch(() => {});
  }
  function restore() {
    if (started && wanted && !blocked() && !video.ended) start();
  }
  function sync() {
    if (blocked()) {
      if (!video.paused) video.pause();
    } else restore();
  }
  page.addEventListener("visibilitychange", sync, { signal });
  page.addEventListener("orbit:dialogchange", sync, { signal });
  page.defaultView?.addEventListener("pageshow", restore, { signal });
  signal.addEventListener("abort", () => video.pause(), { once: true });
  return { start, setPlaying, get wantsPlayback() { return wanted; } };
}

// Each source owns the shared video's listeners until the source is aborted.
export function bindVideoPlayback(
  video: HTMLVideoElement,
  { signal, resume, onDimensions, onReady }: PlaybackOptions,
) {
  const motion = video.ownerDocument.defaultView?.matchMedia("(prefers-reduced-motion: reduce)");
  // Renewing a URL must preserve a user's explicit play or pause, including
  // when they opted into playing a clip with reduced motion enabled.
  const intent = bindPlaybackIntent(video, signal, resume ? !resume.paused : !motion?.matches);
  motion?.addEventListener("change", event => {
    if (event.matches) void intent.setPlaying(false);
  }, { signal });

  function updateDimensions() {
    if (video.videoHeight) {
      onDimensions({ width: video.videoWidth, height: video.videoHeight });
    }
  }

  function startPlayback() {
    updateDimensions();
    if (resume && resume.time > 0 && resume.time < video.duration) {
      video.currentTime = resume.time;
    }
    intent.start();
  }

  let frame: number | undefined;
  let fallback: ReturnType<typeof setTimeout> | undefined;

  function cancelReveal() {
    if (frame !== undefined) video.cancelVideoFrameCallback(frame);
    clearTimeout(fallback);
  }

  function reveal() {
    if (signal.aborted) return;
    cancelReveal();
    onReady();
  }

  function waitForFrame() {
    video.removeEventListener("loadeddata", waitForFrame);
    video.removeEventListener("playing", waitForFrame);
    if (!video.requestVideoFrameCallback || video.paused) {
      reveal();
      return;
    }
    // Decoded data can precede the first painted frame. Keep the poster
    // visible during that gap, but don't stall if playback pauses meanwhile.
    frame = video.requestVideoFrameCallback(reveal);
    fallback = setTimeout(reveal, 250);
  }

  signal.addEventListener("abort", cancelReveal, { once: true });
  video.addEventListener("resize", updateDimensions, { signal });
  video.addEventListener("loadedmetadata", startPlayback, { once: true, signal });
  // Paused videos may only emit loadeddata. Mobile data saving can skip it.
  video.addEventListener("loadeddata", waitForFrame, { signal });
  video.addEventListener("playing", waitForFrame, { signal });
  return intent;
}
