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

  const alignActiveItem = useEffectEvent((height: number) => {
    window.scrollTo({ top: activeIndex * height, behavior: "instant" });
  });

  const updateActiveItem = useEffectEvent((first: Element, height: number) => {
    const index = Math.round(window.scrollY / height);
    const item = items[index];
    if (!item || index === activeIndex) return;

    // A rotation can dispatch scroll before the resize observer runs.
    if (first.getBoundingClientRect().height === height) onActiveItemChange(item);
  });

  useLayoutEffect(() => {
    const first = feedRef.current?.firstElementChild;
    if (!first) return;

    let height = first.getBoundingClientRect().height;
    alignActiveItem(height);

    const onScroll = () => updateActiveItem(first, height);
    const resize = new ResizeObserver(([entry]) => {
      if (entry.contentRect.height === height) return;
      height = entry.contentRect.height;
      alignActiveItem(height);
    });
    resize.observe(first);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      resize.disconnect();
      window.removeEventListener("scroll", onScroll);
    };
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
