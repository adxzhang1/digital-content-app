import assert from "node:assert/strict";
import test from "node:test";
import { observeFeedScroll } from "../src/features/feed/observe-feed-scroll.ts";

function feed(t, activeIndex = 1, dialogOpen = false) {
  const page = new EventTarget();
  page.querySelector = selector => selector === "dialog[open]" && dialogOpen ? {} : null;
  const modal = open => {
    dialogOpen = open;
    page.dispatchEvent(new Event("orbit:dialogchange"));
  };
  const viewport = new EventTarget();
  viewport.innerHeight = 754;
  viewport.visualViewport = Object.assign(new EventTarget(), { height: 754, scale: 1 });
  const keyboard = height => {
    viewport.visualViewport.height = height;
    viewport.visualViewport.dispatchEvent(new Event("resize"));
  };
  viewport.scrollTo = ({ top }) => { viewport.scrollY = top; };
  globalThis.window = viewport;
  t.after(() => { delete globalThis.window; });

  const rect = { height: 754 };
  const selected = [];
  const stop = observeFeedScroll(
    { ownerDocument: page, getBoundingClientRect: () => rect },
    activeIndex,
    5,
    index => selected.push(index),
  );
  t.after(stop);
  const fire = type => viewport.dispatchEvent(new Event(type));
  const scroll = top => {
    viewport.scrollY = top;
    fire("scroll");
  };
  return { rect, page, viewport, selected, stop, fire, scroll, modal, keyboard };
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

test("keyboard pan and dialog inputs never switch posts, including after an earlier swipe", t => {
  const { viewport, fire, scroll, modal, selected, keyboard } = feed(t, 0);
  fire("touchstart");
  scroll(754);
  fire("pointerdown"); // Open Comments on post 2.
  modal(true);
  keyboard(300);
  for (const event of ["pointerdown", "touchstart", "keydown", "wheel"]) {
    fire(event);
    scroll(754 + 475);
    assert.equal(viewport.scrollY, 754 + 475);
    assert.deepEqual(selected, [1]);
  }
  modal(false);
  scroll(1100); // Dismissal is still in progress. Do not fight the keyboard.
  assert.equal(viewport.scrollY, 1100);
  keyboard(754);
  assert.equal(viewport.scrollY, 754);
  scroll(950); // A delayed pan below the post switch threshold.
  assert.equal(viewport.scrollY, 754);
  scroll(1508);
  assert.equal(viewport.scrollY, 754);
  assert.deepEqual(selected, [1]);
  fire("touchstart");
  scroll(1508);
  assert.deepEqual(selected, [1, 2]);
});

test("closing a replacement sheet before rotation settles restores the current post immediately", t => {
  const { viewport, rect, fire, modal, selected, scroll, stop } = feed(t, 3, true);
  assert.equal(viewport.scrollY, undefined);
  fire("pointerdown");
  scroll(475);
  rect.height = 402;
  fire("resize");
  modal(true); // Replacing one sheet with another.
  assert.equal(viewport.scrollY, 475);
  assert.deepEqual(selected, []);
  modal(false);
  assert.equal(viewport.scrollY, 1206);
  stop();
  scroll(0);
  modal(true);
  modal(false);
  assert.equal(viewport.scrollY, 0);
});

test("rotation behind a discussion waits for blur and the last pan before restoring the photo", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { viewport, rect, page, fire, modal, selected, scroll, keyboard } = feed(t, 0);
  modal(true);
  page.activeElement = { matches: () => true };
  keyboard(300);
  scroll(475);
  t.mock.timers.tick(1000);
  assert.equal(viewport.scrollY, 475);
  rect.height = viewport.innerHeight = 402;
  fire("resize");
  keyboard(188);
  t.mock.timers.tick(1000);
  assert.equal(viewport.scrollY, 475); // Still editing in landscape.

  page.activeElement = null;
  page.dispatchEvent(new Event("focusout"));
  t.mock.timers.tick(200);
  scroll(402); // A late pan, with no final visual viewport resize.
  t.mock.timers.tick(200);
  assert.equal(viewport.scrollY, 402);
  t.mock.timers.tick(200);
  assert.equal(viewport.scrollY, 0);
  assert.deepEqual(selected, []);
  modal(false);
  keyboard(402);
  fire("touchstart");
  scroll(402);
  assert.deepEqual(selected, [1]);
});

test("an overlay does not fight keyboard panning, page zoom or a clamped offset", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { viewport, page, modal, selected, scroll, keyboard, stop } = feed(t, 2);
  modal(true);
  keyboard(300);
  scroll(1910);
  t.mock.timers.tick(1000);
  assert.equal(viewport.scrollY, 1910);
  viewport.visualViewport.scale = 2;
  keyboard(754);
  t.mock.timers.tick(1000);
  assert.equal(viewport.scrollY, 1910);
  viewport.visualViewport.scale = 1;
  page.hidden = true;
  keyboard(754);
  t.mock.timers.tick(1000);
  assert.equal(viewport.scrollY, 1910);
  page.hidden = false;
  page.dispatchEvent(new Event("visibilitychange"));
  t.mock.timers.tick(1000);
  assert.equal(viewport.scrollY, 1508);
  scroll(1490);
  t.mock.timers.tick(1000);
  assert.equal(viewport.scrollY, 1490);
  keyboard(754);
  stop();
  t.mock.timers.tick(1000);
  assert.equal(viewport.scrollY, 1490);
  assert.deepEqual(selected, []);
});

test("a missed keyboard resize cannot leave the feed frozen", t => {
  const { viewport, modal, keyboard, scroll, fire, selected } = feed(t, 1);
  modal(true);
  keyboard(350);
  scroll(1200);
  modal(false);
  fire("touchstart");
  assert.equal(viewport.scrollY, 754);
  scroll(1508);
  assert.deepEqual(selected, [2]);
});
