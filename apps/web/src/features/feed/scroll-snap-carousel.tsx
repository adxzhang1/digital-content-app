"use client";

import { useEffectEvent, useId, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import styles from "./scroll-snap-carousel.module.css";

export type ScrollSnapCarouselItem = {
  id: string;
};

export type ScrollSnapCarouselProps<TItem extends ScrollSnapCarouselItem> = {
  items: TItem[];
  renderItem: (item: TItem, options: { isPriority: boolean }) => ReactNode;
};

const VIRTUAL_WINDOW_RADIUS = 1;

const clampIndex = (index: number, length: number) =>
  length <= 0 ? 0 : Math.min(length - 1, Math.max(0, index));

export function ScrollSnapCarousel<TItem extends ScrollSnapCarouselItem>({
  items,
  renderItem,
}: ScrollSnapCarouselProps<TItem>) {
  const carouselRef = useRef<HTMLDivElement | null>(null);
  const positionId = useId();
  const requestedIndex = useRef<number | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const clampedActiveIndex = clampIndex(activeIndex, items.length);
  const getSelectedIndex = useEffectEvent(() => clampedActiveIndex);

  useLayoutEffect(() => {
    const carousel = carouselRef.current;
    if (!carousel) return;

    // Each slide is a real, full-width snap target. Safari can send a
    // scroll event with the old offset during a rotation, before it sends
    // the resize notification. Re-anchor first in either event order.
    let width = carousel.getBoundingClientRect().width;
    let frame = 0;
    const align = () => {
      const index = clampIndex(requestedIndex.current ?? getSelectedIndex(), items.length);
      const left = index * width;
      if (Math.abs(carousel.scrollLeft - left) > 1) carousel.scrollTo({ left, behavior: "instant" });
      if (getSelectedIndex() !== index) setActiveIndex(index);
    };
    const resize = () => {
      const measured = carousel.getBoundingClientRect().width;
      if (!measured || measured === width) return false;
      width = measured;
      cancelAnimationFrame(frame);
      align();
      frame = requestAnimationFrame(() => {
        frame = 0;
        align();
      });
      return true;
    };
    const scroll = () => {
      if (frame || resize() || !width) return;
      const index = clampIndex(Math.round(carousel.scrollLeft / width), items.length);
      if (requestedIndex.current === index) requestedIndex.current = null;
      setActiveIndex(index);
    };
    const manual = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      requestedIndex.current = null;
    };
    const observer = new ResizeObserver(resize);
    observer.observe(carousel);
    carousel.addEventListener("scroll", scroll);
    carousel.addEventListener("pointerdown", manual);
    carousel.addEventListener("wheel", manual, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      carousel.removeEventListener("scroll", scroll);
      carousel.removeEventListener("pointerdown", manual);
      carousel.removeEventListener("wheel", manual);
    };
  }, [items.length]);

  function scrollToIndex(index: number) {
    const carousel = carouselRef.current;
    if (!carousel) return;

    // Consecutive commands build on the destination of a smooth scroll.
    const target = clampIndex(index, items.length);
    requestedIndex.current = target;
    carousel.scrollTo({
      left: target * carousel.getBoundingClientRect().width,
      behavior: Math.abs(target - clampedActiveIndex) > 1 || matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "instant" : "smooth",
    });
  }

  function stepBy(direction: -1 | 1) {
    scrollToIndex((requestedIndex.current ?? clampedActiveIndex) + direction);
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (items.length < 2 || event.target !== event.currentTarget ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    switch (event.key) {
      case "ArrowLeft": stepBy(-1); break;
      case "ArrowRight": stepBy(1); break;
      case "Home": scrollToIndex(0); break;
      case "End": scrollToIndex(items.length - 1); break;
      default: return;
    }
    event.preventDefault();
  }

  return (
    <>
      <div
        role={items.length > 1 ? "group" : undefined}
        aria-roledescription={items.length > 1 ? "carousel" : undefined}
        aria-label={items.length > 1 ? "Photo set" : undefined}
        aria-describedby={items.length > 1 ? positionId : undefined}
        tabIndex={items.length > 1 ? 0 : undefined}
        className={styles.viewer}
        onKeyDown={navigate}
        ref={carouselRef}
      >
        {items.map((item, index) => {
          const nearby = Math.abs(index - clampedActiveIndex) <= VIRTUAL_WINDOW_RADIUS;
          return (
            <div className={styles.snapItem} key={item.id} aria-hidden={index !== clampedActiveIndex}>
              {nearby && renderItem(item, { isPriority: true })}
            </div>
          );
        })}
      </div>
      {items.length > 1 ? (
        <>
          <span id={positionId} className={styles.position} role="status" aria-atomic="true">
            Photo {clampedActiveIndex + 1} of {items.length}
          </span>
          <button
            aria-label="Previous item"
            className={`${styles.button} ${styles.previous}`}
            disabled={clampedActiveIndex === 0}
            onClick={() => stepBy(-1)}
            type="button"
          >
            <svg aria-hidden="true" viewBox="0 0 24 24">
              <path d="m15 18-6-6 6-6" />
            </svg>
          </button>
          <button
            aria-label="Next item"
            className={`${styles.button} ${styles.next}`}
            disabled={clampedActiveIndex === items.length - 1}
            onClick={() => stepBy(1)}
            type="button"
          >
            <svg aria-hidden="true" viewBox="0 0 24 24">
              <path d="m9 18 6-6-6-6" />
            </svg>
          </button>
          <div className={styles.dots} aria-hidden="true">
            {items.map((item, index) => (
              <span
                className={
                  index === clampedActiveIndex ? styles.dotActive : undefined
                }
                key={item.id}
              />
            ))}
          </div>
        </>
      ) : null}
    </>
  );
}
