type PlaybackOptions = {
  signal: AbortSignal;
  resume: { time: number; paused: boolean } | null;
  onDimensions: (size: { width: number; height: number }) => void;
  onReady: () => void;
};

// Each source owns the shared video's listeners until the source is aborted.
export function bindVideoPlayback(
  video: HTMLVideoElement,
  { signal, resume, onDimensions, onReady }: PlaybackOptions,
) {
  const page = video.ownerDocument;
  let playWhenVisible = false;

  function play() {
    if (page?.hidden) {
      playWhenVisible = true;
      return;
    }
    // If autoplay is blocked, the user can still start playback with a tap.
    void video.play().catch(() => {});
  }

  function onVisibilityChange() {
    if (page.hidden && !video.paused) {
      playWhenVisible = true;
      video.pause();
    } else if (!page.hidden && playWhenVisible) {
      playWhenVisible = false;
      play();
    }
  }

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
    if (!resume?.paused) play();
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

  signal.addEventListener("abort", () => {
    cancelReveal();
    video.pause();
  }, { once: true });
  page?.addEventListener("visibilitychange", onVisibilityChange, { signal });
  video.addEventListener("resize", updateDimensions, { signal });
  video.addEventListener("loadedmetadata", startPlayback, { once: true, signal });
  // Paused videos may only emit loadeddata. Mobile data saving can skip it.
  video.addEventListener("loadeddata", waitForFrame, { signal });
  video.addEventListener("playing", waitForFrame, { signal });
}
