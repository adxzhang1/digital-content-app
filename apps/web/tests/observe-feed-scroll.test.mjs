import assert from "node:assert/strict";
import test from "node:test";
import { observeFeedScroll } from "../src/features/feed/observe-feed-scroll.ts";

function feed(t, activeSlot = 1) {
  const viewport = new EventTarget();
  viewport.scrollTo = ({ top }) => { viewport.scrollY = top; };
  globalThis.window = viewport;
  t.after(() => { delete globalThis.window; });

  const rect = { height: 754 };
  const selected = [];
  const stop = observeFeedScroll(
    { getBoundingClientRect: () => rect },
    activeSlot,
    slot => selected.push(slot),
  );
  const fire = type => viewport.dispatchEvent(new Event(type));
  const scroll = top => {
    viewport.scrollY = top;
    fire("scroll");
  };
  return { rect, viewport, selected, stop, fire, scroll };
}

test("rotation preserves the active slot through early and late Safari scrolls", t => {
  const { viewport, rect, fire, scroll, selected } = feed(t);
  assert.equal(viewport.scrollY, 754);
  fire("pointerdown");
  rect.height = 402;
  scroll(0);
  fire("resize");
  assert.equal(viewport.scrollY, 402);
  fire("scrollend");
  scroll(487 * 402);
  assert.equal(viewport.scrollY, 402);
  scroll(403);
  assert.equal(viewport.scrollY, 403);
  assert.deepEqual(selected, []);

  fire("pointerdown");
  fire("resize"); // Toolbar-only resize leaves the snap distance unchanged.
  scroll(804);
  assert.deepEqual(selected, [2]);
});

test("a fast swipe commits one neighbor only after snapping", t => {
  const { fire, scroll, selected, stop } = feed(t);
  fire("pointerdown");
  scroll(1200);
  scroll(754);
  assert.deepEqual(selected, []);
  fire("pointerdown");
  scroll(1507.75);
  scroll(1508);
  scroll(0);
  assert.deepEqual(selected, [2]);

  fire("wheel");
  scroll(0);
  assert.deepEqual(selected, [2, 0]);
  stop();
  fire("pointerdown");
  scroll(1508);
  assert.deepEqual(selected, [2, 0]);
});

test("opening the first post starts at the top and allows keyboard navigation", t => {
  const { viewport, fire, scroll, selected } = feed(t, 0);
  assert.equal(viewport.scrollY, 0);
  fire("keydown");
  scroll(754);
  assert.deepEqual(selected, [1]);
});
