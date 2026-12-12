"use client";

import { useEffectEvent, useLayoutEffect, useMemo, useRef } from "react";
import type { ReactNode } from "react";
import { observeFeedScroll } from "./observe-feed-scroll";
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

  const getActiveIndex = useEffectEvent(() => activeIndex);
  const select = useEffectEvent((index: number) => {
    const item = items[index];
    if (item) onActiveItemChange(item);
  });

  useLayoutEffect(() => {
    const first = feedRef.current?.firstElementChild;
    if (first) return observeFeedScroll(first, getActiveIndex, select);
  }, []);

  return (
    <div aria-label={ariaLabel} className={styles.viewer} ref={feedRef}>
      {items.map((item, index) => (
        <div className={styles.item} inert={index !== activeIndex} key={item.id}>
          {Math.abs(index - activeIndex) <= VIRTUAL_WINDOW_RADIUS &&
            renderItem(item, { isActive: index === activeIndex })}
        </div>
      ))}
    </div>
  );
}
