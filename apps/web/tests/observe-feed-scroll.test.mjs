import assert from "node:assert/strict";
import test from "node:test";
import { observeFeedScroll } from "../src/features/feed/observe-feed-scroll.ts";

test("rotation preserves the selected post through early and late Safari scrolls", t => {
  const viewport = new EventTarget();
  const moves = [];
  viewport.scrollTo = ({ top }) => {
    moves.push(top);
    viewport.scrollY = top;
  };
  globalThis.window = viewport;
  t.after(() => { delete globalThis.window; });

  let height = 754;
  const first = { getBoundingClientRect: () => ({ height }) };
  const selected = [];
  const stop = observeFeedScroll(first, () => 1988, index => selected.push(index));
  const fire = type => viewport.dispatchEvent(new Event(type));
  const scroll = top => {
    viewport.scrollY = top;
    fire("scroll");
  };

  height = 402;
  scroll(1999 * height);
  fire("resize");
  fire("scrollend");
  scroll(487 * height);
  scroll(1988 * height + 1);
  assert.deepEqual(selected, []);
  assert.deepEqual(moves, [1988 * 754, 1988 * height, 1988 * height]);

  for (const input of ["pointerdown", "wheel", "keydown"]) {
    height = height === 402 ? 754 : 402;
    fire("resize");
    fire(input);
    fire("resize"); // Toolbar-only resize keeps the same post height.
    scroll(1989 * height);
  }
  stop();
  scroll(1990 * height);
  assert.deepEqual(selected, [1989, 1989, 1989]);
});
