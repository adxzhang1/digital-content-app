export function observeFeedScroll(
  first: Element,
  activeSlot: number,
  select: (slot: number) => void,
) {
  let height = first.getBoundingClientRect().height;
  let navigating = false;

  const align = () => {
    window.scrollTo({ top: activeSlot * height, behavior: "instant" });
  };

  const onResize = () => {
    const nextHeight = first.getBoundingClientRect().height;
    if (nextHeight === height) return;

    height = nextHeight;
    navigating = false;
    align();
  };

  const onScroll = () => {
    const offset = window.scrollY;
    const slot = Math.round(offset / height);
    if (slot === activeSlot) return;
    // Wait for the snap before moving the window under the gesture.
    if (navigating && Math.abs(offset - slot * height) > 1) return;
    if (first.getBoundingClientRect().height !== height) return;

    // Safari can restore a stale offset after a rotation or a completed swipe.
    if (!navigating || Math.abs(slot - activeSlot) !== 1) {
      align();
      return;
    }
    navigating = false;
    select(slot);
  };

  const onInput = () => {
    navigating = true;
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
