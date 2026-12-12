import assert from "node:assert/strict";
import test from "node:test";
import { observeFeedScroll } from "../src/features/feed/observe-feed-scroll.ts";

function feed(t, activeIndex = 1) {
  const viewport = new EventTarget();
  viewport.scrollTo = ({ top }) => { viewport.scrollY = top; };
  globalThis.window = viewport;
  t.after(() => { delete globalThis.window; });

  const rect = { height: 754 };
  const selected = [];
  const stop = observeFeedScroll(
    { getBoundingClientRect: () => rect },
    activeIndex,
    5,
    index => selected.push(index),
  );
  const fire = type => viewport.dispatchEvent(new Event(type));
  const scroll = top => {
    viewport.scrollY = top;
    fire("scroll");
  };
  return { rect, viewport, selected, stop, fire, scroll };
}

test("opening the second post ignores late scroll restoration until the first swipe", t => {
  const { viewport, fire, scroll, selected } = feed(t, 1);
  fire("scrollend");
  scroll(0);
  assert.equal(viewport.scrollY, 754);
  assert.deepEqual(selected, []);

  fire("touchstart");
  scroll(0);
  fire("touchstart");
  scroll(754);
  assert.deepEqual(selected, [0, 1]);
});

test("rotation preserves the active post through early and late Safari scrolls", t => {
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

test("a swipe changes the active post before snapping and can reverse without new input", t => {
  const { viewport, fire, scroll, selected, stop } = feed(t);
  fire("pointerdown");
  scroll(1100);
  assert.deepEqual(selected, []);
  scroll(1200);
  assert.deepEqual(selected, [2]);
  assert.equal(viewport.scrollY, 1200);
  scroll(1130);
  scroll(1150);
  assert.deepEqual(selected, [2]);
  scroll(1050);
  scroll(754);
  assert.deepEqual(selected, [2, 1]);

  fire("wheel");
  scroll(0);
  assert.deepEqual(selected, [2, 1, 0]);
  stop();
  fire("pointerdown");
  scroll(1508);
  assert.deepEqual(selected, [2, 1, 0]);
});

test("fractional snaps keep stable offsets through repeated forward and back swipes", t => {
  const { viewport, fire, scroll, selected, rect } = feed(t);
  for (const index of [2, 3, 4, 3, 2]) {
    fire("touchstart");
    const offset = index * rect.height - 2.5;
    scroll(offset);
    assert.equal(viewport.scrollY, offset);
    scroll(index * rect.height);
  }
  assert.deepEqual(selected, [2, 3, 4, 3, 2]);
  rect.height = 402;
  fire("resize");
  assert.equal(viewport.scrollY, 804);
});

test("rubber band scrolling stays inside the feed", t => {
  const { fire, scroll, selected } = feed(t, 0);
  fire("touchstart");
  scroll(-500);
  assert.deepEqual(selected, []);
  scroll(4 * 754);
  scroll(5 * 754);
  assert.deepEqual(selected, [4]);
});

test("opening the first post starts at the top and allows keyboard navigation", t => {
  const { viewport, fire, scroll, selected } = feed(t, 0);
  assert.equal(viewport.scrollY, 0);
  fire("keydown");
  scroll(754);
  assert.deepEqual(selected, [1]);
});

test("a temporarily hidden feed retains its post until layout recovers", t => {
  const { viewport, rect, fire, scroll, selected } = feed(t, 3);
  rect.height = 0;
  fire("resize");
  scroll(0);
  rect.height = 600;
  fire("resize");
  assert.equal(viewport.scrollY, 1800);
  assert.deepEqual(selected, []);
  fire("touchstart");
  scroll(1200);
  assert.deepEqual(selected, [2]);
});
