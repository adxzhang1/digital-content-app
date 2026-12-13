"use client";

import { useEffectEvent, useLayoutEffect, useRef } from "react";
import type { ReactNode } from "react";
import { observeFeedScroll } from "./observe-feed-scroll";
import styles from "./scroll-snap-feed.module.css";

type ScrollSnapFeedProps<TItem> = {
  activeIndex: number;
  ariaLabel: string;
  items: TItem[];
  renderWindow: { behind: number; ahead: number };
  onActiveItemChange: (item: TItem) => void;
  renderItem: (item: TItem, isActive: boolean) => ReactNode;
};

export function ScrollSnapFeed<TItem extends { postId: string }>({
  activeIndex,
  ariaLabel,
  items,
  renderWindow,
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
  // Mount the preview window before those rows enter the viewport.
  return (
    <div aria-label={ariaLabel} className={styles.viewer} ref={feedRef}>
      {items.map((item, index) => {
        const offset = index - activeIndex;
        const isActive = offset === 0;
        const mounted = offset >= -renderWindow.behind && offset <= renderWindow.ahead;
        return (
          <div className={styles.item} inert={!isActive} key={item.postId}>
            {mounted && renderItem(item, isActive)}
          </div>
        );
      })}
    </div>
  );
}
