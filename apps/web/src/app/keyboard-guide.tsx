"use client";

import { useEffect, useRef, useState } from "react";
import styles from "./keyboard-guide.module.css";

const minimumLineHeight = 28;
const keyboardSettleMs = 350;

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
    let compact: HTMLElement | undefined;

    function resetField() {
      compact?.classList.remove(styles.compact);
      compact?.style.removeProperty("--typing-height");
      compact = undefined;
      region?.classList.remove(styles.scrollRoom);
      region?.classList.remove(styles.hideNavigation);
      region?.style.removeProperty("--typing-insets");
      dialog?.classList.remove(styles.alignTop);
      dialog?.style.removeProperty("--typing-top");
    }

    function fit() {
      if (!viewport || document.hidden || !document.hasFocus() || !landscape.matches) return;
      const field = document.activeElement;
      if (!region?.contains(field) || !(field instanceof HTMLTextAreaElement ||
          (field instanceof HTMLInputElement && ["text", "search", "email", "password"].includes(field.type)))) return;
      if (viewport.scale > 1.05 || window.innerHeight - viewport.height < 100) {
        resetField();
        return;
      }

      // Page inputs move with window.scrollBy. On iOS, offsetTop can
      // track that same scroll while the keyboard is up. Applying it a
      // second time would move a visible field back under the keyboard.
      // Only the fixed dialog needs the layout-to-visual offset.
      const offset = dialog ? Math.max(0, viewport.offsetTop) : 0;
      const visibleTop = offset + 2;
      const visibleBottom = offset + viewport.height - 2;
      if (visibleBottom - visibleTop < minimumLineHeight) {
        // With Safari's tab row, accessory bar and keyboard all showing,
        // the viewport can stay at zero height. Never accept blind typing.
        field.blur();
        setNeedsPortrait(true);
        return;
      }

      setNeedsPortrait(false);
      // A centered dialog or fixed masthead can consume the strip left
      // above the keyboard. Move it only if a full line couldn't fit.
      const headerBottom = masthead?.getBoundingClientRect().bottom ?? 0;
      const hideNavigation = !dialog && visibleBottom - headerBottom < minimumLineHeight + 2;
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
      const top = Math.max(frameTop + 2, visibleTop);
      const bottom = Math.min(frameBottom - 2, visibleBottom);
      const room = Math.floor(bottom - top);
      if (room < field.getBoundingClientRect().height || compact === field) {
        compact = field;
        field.style.setProperty("--typing-height", room + "px");
        field.classList.add(styles.compact);
      }
      // Provide enough temporary scroll range even for the last field.
      const before = dialog ? top - frameTop : 0;
      region.style.setProperty("--typing-insets", before + "px " + (frameBottom - bottom) + "px");
      region.classList.add(styles.scrollRoom);
      const box = field.getBoundingClientRect();
      if (box.top < top || box.bottom > bottom) {
        const shift = (box.top + box.bottom - top - bottom) / 2;
        if (dialog) dialog.scrollTop += shift;
        else window.scrollBy({ top: shift, behavior: "instant" });
      }
    }

    function schedule() {
      window.clearTimeout(timer);
      if (!landscape.matches) {
        resetField();
        setNeedsPortrait(false);
      } else if (!document.hidden) {
        // Wait out intermediate zero-height frames during rotation, keyboard
        // animation and app switching before deciding if a line really fits.
        timer = window.setTimeout(fit, keyboardSettleMs);
      }
    }
    const lifetime = new AbortController();
    const { signal } = lifetime;
    region.addEventListener("focusin", schedule, { signal });
    region.addEventListener("focusout", resetField, { signal });
    viewport.addEventListener("resize", schedule, { signal });
    viewport.addEventListener("scroll", schedule, { signal });
    document.addEventListener("visibilitychange", schedule, { signal });
    landscape.addEventListener("change", schedule, { signal });
    return () => {
      window.clearTimeout(timer);
      lifetime.abort();
      resetField();
    };
  }, []);

  return (
    <p ref={hint} role="status" className={styles.hint} data-inline={inline} hidden={!needsPortrait}>
      Rotate to portrait for more typing space. Your text is still here.
    </p>
  );
}
