// Switch at 55% in either direction so small reversals do not restart playback.
const switchThreshold = 0.55;
const dialogSettleMs = 350;

export function observeFeedScroll(
  first: Element,
  initialIndex: number,
  count: number,
  select: (index: number) => void,
) {
  const page = first.ownerDocument;
  const viewport = window.visualViewport;
  let dialogOpen = Boolean(page.querySelector("dialog[open]"));
  let settling: ReturnType<typeof setTimeout> | undefined;
  let restoring = false;
  let height = first.getBoundingClientRect().height;
  let activeIndex = initialIndex;
  // Navigation and rotation can restore a stale scroll offset after layout.
  // Keep the selected post until the first gesture in the feed.
  let preservePost = true;

  const align = () => {
    window.scrollTo({ top: activeIndex * height, behavior: "instant" });
  };

  const measure = () => {
    const nextHeight = first.getBoundingClientRect().height;
    if (!nextHeight || (!restoring && nextHeight === height)) return;

    restoring = false;
    height = nextHeight;
    preservePost = true;
    align();
  };

  const keyboardSized = () => viewport && viewport.scale <= 1.05 && window.innerHeight - viewport.height >= 100;

  // Safari can pan as far as the next photo while editing, then dismiss
  // the keyboard on rotation without undoing the pan. Let the animation
  // finish and realign the background once, without changing selection.
  const settleDialog = () => {
    clearTimeout(settling);
    settling = undefined;
    if (!dialogOpen || page.hidden) return;
    settling = setTimeout(() => {
      settling = undefined;
      if (page.hidden || page.activeElement?.matches("input, textarea, [contenteditable]") ||
          (viewport && (viewport.scale > 1.05 || viewport.height <= 0))) return;
      const nextHeight = first.getBoundingClientRect().height;
      // A resized 100lvh row confirms rotation even when Safari retains
      // an old keyboard-sized visual viewport after the field lost focus.
      if (!nextHeight || (keyboardSized() && nextHeight === height)) return;
      height = nextHeight;
      if (Math.abs(window.scrollY - activeIndex * height) > 1) align();
    }, dialogSettleMs);
  };

  const onResize = () => {
    if (dialogOpen) return settleDialog();
    // Closing the sheet can precede keyboard dismissal. Let Safari finish
    // panning before aligning the underlying document, including on rotation.
    if (restoring && keyboardSized()) return;
    measure();
  };

  const onDialogChange = () => {
    dialogOpen = Boolean(page.querySelector("dialog[open]"));
    preservePost = true;
    restoring = !dialogOpen;
    settleDialog();
    if (restoring) onResize();
  };

  const onScroll = () => {
    if (dialogOpen) {
      // Delay a pending correction during a pan. Our own scroll must
      // never start a new one, even when the browser clamps the offset.
      if (settling !== undefined) settleDialog();
      return;
    }
    if (restoring || !height) return;
    const position = window.scrollY / height;
    // A delayed pan can leave even the right card stranded mid-frame.
    // Allow a pixel for fractional layout and rounded scroll coordinates.
    if (!preservePost && Math.abs(position - activeIndex) < switchThreshold) return;
    if (first.getBoundingClientRect().height !== height) return;

    if (preservePost) {
      if (Math.abs(window.scrollY - activeIndex * height) > 1) align();
      return;
    }

    const index = Math.max(0, Math.min(count - 1, Math.round(position)));
    if (index === activeIndex) return;
    activeIndex = index;
    select(index);
  };

  const onInput = () => {
    if (dialogOpen) return;
    // A browser may omit its final viewport resize. The next gesture back
    // in the feed must still start from the original post and allow swipes.
    if (restoring) measure();
    preservePost = false;
  };

  if (dialogOpen) settleDialog();
  else align();
  const events = new AbortController();
  const options = { passive: true, signal: events.signal };
  page.addEventListener("orbit:dialogchange", onDialogChange, options);
  page.addEventListener("focusout", settleDialog, options);
  page.addEventListener("visibilitychange", settleDialog, options);
  viewport?.addEventListener("resize", onResize, options);
  window.addEventListener("pointerdown", onInput, options);
  window.addEventListener("touchstart", onInput, options);
  window.addEventListener("wheel", onInput, options);
  window.addEventListener("keydown", onInput, options);
  window.addEventListener("resize", onResize, options);
  window.addEventListener("scroll", onScroll, options);
  return () => {
    clearTimeout(settling);
    events.abort();
  };
}
