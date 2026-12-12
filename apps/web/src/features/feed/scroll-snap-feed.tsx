"use client";

import {
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import type { CSSProperties, ReactNode } from "react";
import styles from "./scroll-snap-feed.module.css";

export type ScrollSnapFeedItem = {
  id: string;
};

export type ScrollSnapFeedProps<TItem extends ScrollSnapFeedItem> = {
  activeItemId: string;
  ariaLabel: string;
  items: TItem[];
  onActiveItemChange: (item: TItem) => void;
  renderItem: (item: TItem, options: { isActive: boolean }) => ReactNode;
};

const VIRTUAL_WINDOW_RADIUS = 1;
const SCROLL_IDLE_MS = 100;

export function ScrollSnapFeed<TItem extends ScrollSnapFeedItem>({
  activeItemId,
  ariaLabel,
  items,
  onActiveItemChange,
  renderItem,
}: ScrollSnapFeedProps<TItem>) {
  const feedRef = useRef<HTMLDivElement | null>(null);
  const activeIndex = useMemo(
    () => Math.max(0, items.findIndex((item) => item.id === activeItemId)),
    [activeItemId, items],
  );
  const start = Math.max(0, activeIndex - VIRTUAL_WINDOW_RADIUS);
  const visible = items.slice(start, activeIndex + VIRTUAL_WINDOW_RADIUS + 1);
  const snapItems = useMemo(
    () => items.map(item => (
      <div aria-hidden="true" className={styles.snapItem} key={item.id}>
        <div />
      </div>
    )),
    [items],
  );

  const alignCurrentPost = useEffectEvent((height: number) => {
    window.scrollTo({ top: activeIndex * height, behavior: "instant" });
  });
  const updateActivePost = useEffectEvent((index: number, height: number, first: Element) => {
    const item = items[index];
    if (!item || index === activeIndex) return;
    // Rotation can dispatch scroll before ResizeObserver updates the stride.
    if (first.getBoundingClientRect().height === height) onActiveItemChange(item);
  });

  useLayoutEffect(() => {
    const feed = feedRef.current;
    const first = feed?.firstElementChild;
    if (!feed || !first || !first.nextElementSibling) return;

    // Toolbar movement leaves the large viewport height unchanged.
    let height = first.getBoundingClientRect().height;
    alignCurrentPost(height);
    let rotationFrame = 0;
    let betweenPosts = false;
    let pinnedIndex = Math.round(window.scrollY / height);
    let previousDistance = 0;
    let settleTimer: number | undefined;
    let touching = false;

    // Safari continues drifting behind translucent bars after momentum stops.
    // Pin the visible row without writing scrollTop or remounting its media.
    const pin = () => {
      if (touching || !betweenPosts) return;
      pinnedIndex = Math.round(window.scrollY / height);
      betweenPosts = false;
      feed.removeAttribute("data-between-posts");
    };
    const schedulePin = () => {
      clearTimeout(settleTimer);
      if (!touching && betweenPosts) {
        settleTimer = window.setTimeout(pin, SCROLL_IDLE_MS);
      }
    };
    const onTouch = (event: TouchEvent) => {
      touching = event.touches.length > 0;
      schedulePin();
    };
    const onScroll = () => {
      if (rotationFrame) return;
      const offset = window.scrollY;
      const index = Math.round(offset / height);
      const distance = Math.abs(offset - index * height);
      // Once pinned, further motion toward that same snap point is invisible.
      const departing = touching || index !== pinnedIndex || distance > previousDistance + 1;
      previousDistance = distance;
      if (distance <= 1) {
        pin();
      } else if (!betweenPosts && departing) {
        betweenPosts = true;
        feed.setAttribute("data-between-posts", "");
      }
      schedulePin();
      updateActivePost(index, height, first);
    };
    const resize = new ResizeObserver(([entry]) => {
      const next = entry.contentRect.height;
      if (!next || next === height) return;
      height = next;
      // Safari restores its own offset during rotation. Align after layout.
      cancelAnimationFrame(rotationFrame);
      rotationFrame = requestAnimationFrame(() => {
        alignCurrentPost(height);
        rotationFrame = 0;
        onScroll();
      });
    });
    resize.observe(first);
    const events = new AbortController();
    const options = { passive: true, signal: events.signal };
    window.addEventListener("scroll", onScroll, options);
    window.addEventListener("touchstart", onTouch, options);
    window.addEventListener("touchend", onTouch, options);
    window.addEventListener("touchcancel", onTouch, options);
    return () => {
      cancelAnimationFrame(rotationFrame);
      resize.disconnect();
      clearTimeout(settleTimer);
      events.abort();
    };
  }, []);

  return (
    <div aria-label={ariaLabel} className={styles.viewer}>
      <div className={styles.track} ref={feedRef}>{snapItems}</div>
      {visible.map((item, offset) => {
        const index = start + offset;
        return (
          <div
            inert={index !== activeIndex}
            className={styles.item}
            key={item.id}
            style={{ "--post-top": `${index * 100}lvh` } as CSSProperties}
          >
            {renderItem(item, { isActive: index === activeIndex })}
          </div>
        );
      })}
    </div>
  );
}
