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

  // Keep both scroll boundaries one post away, even deep in a long feed.
  const start = Math.max(0, activeIndex - 1);
  const visible = items.slice(start, activeIndex + 2);

  const select = useEffectEvent((slot: number) => {
    const item = visible[slot];
    if (item) onActiveItemChange(item);
  });

  useLayoutEffect(() => {
    const first = feedRef.current?.firstElementChild;
    if (first) return observeFeedScroll(first, activeIndex - start, select);
  }, [activeIndex, start]);

  return (
    <div aria-label={ariaLabel} className={styles.viewer} ref={feedRef}>
      {visible.map((item, slot) => {
        const isActive = start + slot === activeIndex;
        return (
          <div className={styles.item} inert={!isActive} key={item.id}>
            {renderItem(item, { isActive })}
          </div>
        );
      })}
    </div>
  );
}
