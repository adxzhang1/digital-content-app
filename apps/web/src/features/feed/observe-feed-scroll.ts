export function observeFeedScroll(
  first: Element,
  getActiveIndex: () => number,
  select: (index: number) => void,
) {
  let height = first.getBoundingClientRect().height;
  let preservePost = false;

  const align = () => {
    window.scrollTo({ top: getActiveIndex() * height, behavior: "instant" });
  };

  const onResize = () => {
    const nextHeight = first.getBoundingClientRect().height;
    if (nextHeight === height) return;

    // Safari can restore a stale offset even after rotation and scrollend.
    // Preserve the selection until the next user gesture.
    height = nextHeight;
    preservePost = true;
    align();
  };

  const onScroll = () => {
    const index = Math.round(window.scrollY / height);
    if (index === getActiveIndex()) return;
    // Scroll can arrive before resize when the viewport changes.
    if (first.getBoundingClientRect().height !== height) return;
    if (preservePost) align();
    else select(index);
  };

  const onInput = () => {
    preservePost = false;
  };

  align();
  const events = new AbortController();
  const options = { passive: true, signal: events.signal };
  window.addEventListener("pointerdown", onInput, options);
  window.addEventListener("wheel", onInput, options);
  window.addEventListener("keydown", onInput, options);
  window.addEventListener("resize", onResize, options);
  window.addEventListener("scroll", onScroll, options);
  return () => events.abort();
}
