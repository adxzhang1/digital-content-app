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
    // If autoplay is blocked, the user can still start playback with a tap.
    if (!resume?.paused) void video.play().catch(() => {});
  }

  function reveal() {
    video.removeEventListener("loadeddata", reveal);
    video.removeEventListener("playing", reveal);
    onReady();
  }

  signal.addEventListener("abort", () => video.pause(), { once: true });
  video.addEventListener("resize", updateDimensions, { signal });
  video.addEventListener("loadedmetadata", startPlayback, { once: true, signal });
  // Paused videos may only emit loadeddata. Mobile data saving can skip it.
  video.addEventListener("loadeddata", reveal, { signal });
  video.addEventListener("playing", reveal, { signal });
}
