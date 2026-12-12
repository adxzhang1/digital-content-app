"use client";

import { useEffectEvent, useLayoutEffect, useMemo, useRef } from "react";
import type { ReactNode } from "react";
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
  const heightRef = useRef(0);

  const alignActiveItem = useEffectEvent((feed: HTMLDivElement) => {
    heightRef.current = feed.clientHeight;
    feed.scrollTop = activeIndex * heightRef.current;
  });

  useLayoutEffect(() => {
    const feed = feedRef.current;
    if (!feed) return;

    alignActiveItem(feed);
    const resize = new ResizeObserver(() => {
      if (feed.clientHeight !== heightRef.current) alignActiveItem(feed);
    });
    resize.observe(feed);
    return () => resize.disconnect();
  }, []);

  function handleScroll() {
    const feed = feedRef.current;
    const height = heightRef.current;
    if (!feed || !height || feed.clientHeight !== height) return;

    const index = Math.round(feed.scrollTop / height);
    const item = items[index];
    if (item && index !== activeIndex) onActiveItemChange(item);
  }

  return (
    <div
      aria-label={ariaLabel}
      className={styles.viewer}
      onScroll={handleScroll}
      ref={feedRef}
    >
      {items.map((item, index) => (
        <div className={styles.item} inert={index !== activeIndex} key={item.id}>
          {Math.abs(index - activeIndex) <= VIRTUAL_WINDOW_RADIUS &&
            renderItem(item, { isActive: index === activeIndex })}
        </div>
      ))}
    </div>
  );
}
