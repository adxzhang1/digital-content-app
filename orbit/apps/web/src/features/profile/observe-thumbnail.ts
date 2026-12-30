// One observer for the grid. Skip tiles that only cross the viewport during a fling.
const waiting = new WeakMap<Element, (visible: boolean) => void>();
let observer: IntersectionObserver | undefined;

export function observeThumbnail(tile: Element, load: () => void) {
  observer ??= new IntersectionObserver(entries => {
    for (const entry of entries) waiting.get(entry.target)?.(entry.isIntersecting);
  });

  let first = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function stop() {
    clearTimeout(timer);
    if (waiting.delete(tile)) observer?.unobserve(tile);
  }
  function show() {
    stop();
    load();
  }
  waiting.set(tile, visible => {
    clearTimeout(timer);
    // Load the initial viewport immediately. Give scrolling tiles time to pass.
    if (first && visible) show();
    else if (visible) timer = setTimeout(show, 75);
    first = false;
  });
  observer.observe(tile);
  return stop;
}
