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

  // Keep both scroll boundaries one post away, even deep in a long feed.
  const start = Math.max(0, activeIndex - 1);
  const visible = items.slice(start, activeIndex + 2);

  const select = useEffectEvent((slot: number) => {
    const item = visible[slot];
    if (item) onActiveItemChange(item);
  });

  useLayoutEffect(() => {
    const first = feedRef.current?.firstElementChild;
    if (first && visible.length > 1) {
      return observeFeedScroll(first, activeIndex - start, select);
    }
  }, [activeIndex, start, visible.length]);

  return (
    <div aria-label={ariaLabel} className={styles.viewer} ref={feedRef}>
      {visible.map((item, slot) => {
        const isActive = start + slot === activeIndex;
        return (
          <div className={styles.item} inert={!isActive} key={item.postId}>
            {renderItem(item, isActive)}
          </div>
        );
      })}
    </div>
  );
}
