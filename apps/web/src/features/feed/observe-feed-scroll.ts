// Switch at 55% in either direction so small reversals do not restart playback.
const switchThreshold = 0.55;

export function observeFeedScroll(
  first: Element,
  initialIndex: number,
  count: number,
  select: (index: number) => void,
) {
  let height = first.getBoundingClientRect().height;
  let activeIndex = initialIndex;
  // Navigation and rotation can restore a stale scroll offset after layout.
  // Keep the selected post until the first gesture in the feed.
  let preservePost = true;

  const align = () => {
    window.scrollTo({ top: activeIndex * height, behavior: "instant" });
  };

  const onResize = () => {
    const nextHeight = first.getBoundingClientRect().height;
    if (!nextHeight || nextHeight === height) return;

    height = nextHeight;
    preservePost = true;
    align();
  };

  const onScroll = () => {
    if (!height) return;
    const position = window.scrollY / height;
    if (Math.abs(position - activeIndex) < switchThreshold) return;
    if (first.getBoundingClientRect().height !== height) return;

    if (preservePost) {
      align();
      return;
    }

    const index = Math.max(0, Math.min(count - 1, Math.round(position)));
    if (index === activeIndex) return;
    activeIndex = index;
    select(index);
  };

  const onInput = () => {
    preservePost = false;
  };

  align();
  const events = new AbortController();
  const options = { passive: true, signal: events.signal };
  window.addEventListener("pointerdown", onInput, options);
  window.addEventListener("touchstart", onInput, options);
  window.addEventListener("wheel", onInput, options);
  window.addEventListener("keydown", onInput, options);
  window.addEventListener("resize", onResize, options);
  window.addEventListener("scroll", onScroll, options);
  return () => events.abort();
}
