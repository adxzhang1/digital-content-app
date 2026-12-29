"use client";

import { useEffect, useRef, useState } from "react";
import styles from "./keyboard-guide.module.css";

const minimumLineHeight = 28;
const keyboardSettleMs = 350;

function textControl(target: EventTarget | null): target is HTMLTextAreaElement | HTMLInputElement {
  return target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLInputElement && ["text", "search", "email", "password"].includes(target.type));
}

// Place inside the form or group of text fields it protects. Safari can
// leave a much smaller visual viewport inside the layout viewport.
export function KeyboardGuide({ inline = false }: { inline?: boolean }) {
  const hint = useRef<HTMLParagraphElement>(null);
  const [needsPortrait, setNeedsPortrait] = useState(false);

  useEffect(() => {
    if (inline && needsPortrait) {
      // The keyboard may have scrolled the search row under the masthead.
      // Keep the hint in normal flow so it can't obscure the field itself.
      hint.current?.scrollIntoView({ block: "start", behavior: "instant" });
    }
  }, [inline, needsPortrait]);

  useEffect(() => {
    const region = hint.current?.parentElement;
    const viewport = window.visualViewport;
    if (!region || !viewport || !navigator.maxTouchPoints) return;
    const dialog = region.closest("dialog");
    const masthead = document.querySelector("body > header");
    const landscape = matchMedia("(min-width: 540px) and (max-height: 520px)");
    let timer = 0;
    let blurFrame = 0;
    let compact: HTMLElement | undefined;
    let correction: { original: number; applied: number } | undefined;

    function resetField() {
      // Respect a manual scroll while typing. Only undo our own adjustment.
      const restore = correction && dialog?.scrollTop === correction.applied ? correction.original : undefined;
      correction = undefined;
      compact?.classList.remove(styles.compact);
      compact?.style.removeProperty("--typing-height");
      compact = undefined;
      region?.classList.remove(styles.scrollRoom);
      region?.classList.remove(styles.pageRoom);
      region?.classList.remove(styles.hideNavigation);
      region?.style.removeProperty("--typing-insets");
      region?.style.removeProperty("--typing-room");
      dialog?.classList.remove(styles.alignTop);
      dialog?.style.removeProperty("--typing-top");
      if (dialog && restore !== undefined) dialog.scrollTop = restore;
    }

    function fit() {
      if (!viewport || document.hidden || !document.hasFocus() || (!dialog && !inline && !landscape.matches)) return;
      const field = document.activeElement;
      if (!region?.contains(field) || !textControl(field)) return;
      if (viewport.scale > 1.05 || window.innerHeight - viewport.height < 100) {
        resetField();
        return;
      }

      // Page inputs move with window.scrollBy. On iOS, offsetTop can
      // track that same scroll while the keyboard is up. Applying it a
      // second time would move a visible field back under the keyboard.
      // Only the fixed dialog needs the layout-to-visual offset.
      const offset = dialog ? Math.max(0, viewport.offsetTop) : 0;
      const portrait = !landscape.matches;
      const visibleTop = offset + (portrait ? 12 : 2);
      // Leave room for Safari's floating address and keyboard controls.
      const inset = portrait ? Math.min(56, viewport.height / 5) : 2;
      const visibleBottom = offset + viewport.height - inset;
      if (visibleBottom - visibleTop < minimumLineHeight) {
        if (portrait) return;
        // With Safari's tab row, accessory bar and keyboard all showing,
        // the viewport can stay at zero height. Never accept blind typing.
        field.blur();
        setNeedsPortrait(true);
        return;
      }

      setNeedsPortrait(false);
      const footer = portrait && dialog ? region.querySelector(":scope > footer") : null;
      if (portrait && dialog) {
        const rect = dialog.getBoundingClientRect();
        const edge = footer?.getBoundingClientRect().top ?? rect.bottom;
        const box = field.getBoundingClientRect();
        if (box.top >= Math.max(rect.top + 8, visibleTop) &&
            box.bottom <= Math.min(rect.bottom - 8, edge - 8, visibleBottom)) return;

        if (correction?.applied !== dialog.scrollTop) {
          correction = { original: dialog.scrollTop, applied: dialog.scrollTop };
        }
        // A short, centered dialog may have no scroll range at all. Add
        // temporary space before measuring it and the field a second time.
        const after = Math.max(0, window.innerHeight - visibleBottom);
        region.style.setProperty("--typing-insets", offset + "px " + after + "px");
        region.classList.add(styles.scrollRoom);
      }
      // A centered dialog or fixed masthead can consume the strip left
      // above the keyboard. Move it only if a full line couldn't fit.
      const headerBottom = masthead?.getBoundingClientRect().bottom ?? 0;
      const hideNavigation = !dialog && !portrait && visibleBottom - headerBottom < minimumLineHeight + 2;
      region.classList.toggle(styles.hideNavigation, hideNavigation);
      if (dialog) {
        const rect = dialog.getBoundingClientRect();
        if (visibleBottom - rect.top < minimumLineHeight + 2 || rect.bottom - visibleTop < minimumLineHeight + 2) {
          dialog.style.setProperty("--typing-top", visibleTop - 2 + "px");
          dialog.classList.add(styles.alignTop);
        }
      }
      const bounds = dialog?.getBoundingClientRect();
      const frameTop = bounds?.top ?? (hideNavigation ? 0 : headerBottom);
      const frameBottom = bounds?.bottom ?? window.innerHeight;
      const top = Math.max(frameTop + (portrait && !dialog ? 8 : 2), visibleTop);
      const bottom = Math.min(frameBottom - 2, visibleBottom, (footer?.getBoundingClientRect().top ?? Infinity) - 8);
      const room = Math.floor(bottom - top);
      if (portrait && !dialog && room < minimumLineHeight) return;
      if (room < field.getBoundingClientRect().height || compact === field) {
        compact = field;
        field.style.setProperty("--typing-height", room + "px");
        field.classList.add(styles.compact);
      }
      // Provide enough temporary scroll range even for the last field.
      if (!portrait) {
        const before = dialog ? top - frameTop : 0;
        region.style.setProperty("--typing-insets", before + "px " + (frameBottom - bottom) + "px");
        region.classList.add(styles.scrollRoom);
      }
      const box = field.getBoundingClientRect();
      if (box.top < top || box.bottom > bottom) {
        const shift = (box.top + box.bottom - top - bottom) / 2;
        if (portrait && !dialog && shift > 0 &&
            window.scrollY + shift > document.documentElement.scrollHeight - window.innerHeight) {
          // Filtering may leave too little content to scroll a search field
          // above the keyboard. Keep the page's existing padding intact.
          region.style.setProperty("--typing-room", (window.innerHeight - bottom) + "px");
          region.classList.add(styles.pageRoom);
        }
        if (dialog) dialog.scrollTop += shift;
        else window.scrollBy({ top: shift, behavior: "instant" });
      }
      if (correction && dialog) correction.applied = dialog.scrollTop;
    }

    function schedule() {
      window.clearTimeout(timer);
      if (!landscape.matches && !dialog && !inline) return;
      if (!document.hidden) {
        // Wait out intermediate zero-height frames during rotation, keyboard
        // animation and app switching before deciding if a line really fits.
        timer = window.setTimeout(fit, keyboardSettleMs);
      }
    }
    const lifetime = new AbortController();
    const { signal } = lifetime;
    region.addEventListener("focusin", event => {
      if (textControl(event.target)) cancelAnimationFrame(blurFrame);
      schedule();
    }, { signal });
    region.addEventListener("focusout", () => {
      // Finish a tap on a result or action before changing the scroll position.
      cancelAnimationFrame(blurFrame);
      if (correction || region.classList.contains(styles.pageRoom)) blurFrame = requestAnimationFrame(resetField);
      else resetField();
    }, { signal });
    // A short filtered list can clamp the page's scroll position even
    // when the keyboard and visual viewport don't change at all.
    const observer = inline ? new ResizeObserver(() => {
      if (!landscape.matches && region.contains(document.activeElement)) schedule();
    }) : null;
    observer?.observe(region);
    viewport.addEventListener("resize", schedule, { signal });
    viewport.addEventListener("scroll", schedule, { signal });
    document.addEventListener("visibilitychange", schedule, { signal });
    landscape.addEventListener("change", () => {
      resetField();
      setNeedsPortrait(false);
      schedule();
    }, { signal });
    return () => {
      window.clearTimeout(timer);
      cancelAnimationFrame(blurFrame);
      observer?.disconnect();
      lifetime.abort();
      resetField();
    };
  }, [inline]);

  return (
    <p ref={hint} role="status" className={styles.hint} data-inline={inline} hidden={!needsPortrait}>
      Rotate to portrait for more typing space. Your text is still here.
    </p>
  );
}
