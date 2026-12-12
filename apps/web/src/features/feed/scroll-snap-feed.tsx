"use client";

import { useEffectEvent, useLayoutEffect, useRef } from "react";
import type { ReactNode } from "react";
import { observeFeedScroll } from "./observe-feed-scroll";
import styles from "./scroll-snap-feed.module.css";

type ScrollSnapFeedProps<TItem> = {
  activeIndex: number;
  ariaLabel: string;
  items: TItem[];
  onActiveItemChange: (item: TItem) => void;
  renderItem: (item: TItem, isActive: boolean) => ReactNode;
};

export function ScrollSnapFeed<TItem extends { postId: string }>({
  activeIndex,
  ariaLabel,
  items,
  onActiveItemChange,
  renderItem,
}: ScrollSnapFeedProps<TItem>) {
  const feedRef = useRef<HTMLDivElement | null>(null);

  const getActiveIndex = useEffectEvent(() => activeIndex);
  const select = useEffectEvent((index: number) => {
    const item = items[index];
    if (item) onActiveItemChange(item);
  });

  useLayoutEffect(() => {
    const first = feedRef.current?.firstElementChild;
    if (first && items.length > 1) {
      return observeFeedScroll(first, getActiveIndex(), items.length, select);
    }
  }, [items]);

  // Keep native snap targets stationary through momentum and reversals.
  // Only the current post and its neighbors need media mounted.
  return (
    <div aria-label={ariaLabel} className={styles.viewer} ref={feedRef}>
      {items.map((item, index) => {
        const isActive = index === activeIndex;
        return (
          <div className={styles.item} inert={!isActive} key={item.postId}>
            {Math.abs(index - activeIndex) <= 1 && renderItem(item, isActive)}
          </div>
        );
      })}
    </div>
  );
}
