"use client";

import { useEffect, useRef, type MouseEvent, type ReactNode } from "react";
import { openDialog } from "./dialog-lifetime";
import styles from "./modal.module.css";

// A native dialog receives backdrop events on the dialog element itself.
// Distinguish a real outside tap from the dialog's own padding or scrollbar.
function onBackdrop(event: MouseEvent<HTMLDialogElement>) {
  if (event.target !== event.currentTarget) return false;
  const { left, top, right, bottom } = event.currentTarget.getBoundingClientRect();
  return event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom;
}

export function Modal({
  title,
  onClose,
  dismissOnBackdrop = false,
  children,
}: {
  title: string;
  onClose: () => void;
  dismissOnBackdrop?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const outside = useRef(false);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const pageTop = window.scrollY;
    const close = openDialog(dialog);
    if (!navigator.maxTouchPoints || !dialog.querySelector("input, textarea")) return close;

    // Safari can retain the keyboard pan on a second resize after rotating.
    // Restore the editor header on rotation and correct a clipped page without
    // moving a field while someone is typing or zoomed in.
    let landscape = window.innerWidth > window.innerHeight;
    const reframe = () => {
      const previous = landscape;
      landscape = window.innerWidth > window.innerHeight;
      if (window.visualViewport?.scale !== 1 || dialog.querySelector("input:focus, textarea:focus")) return;
      if (landscape && !previous) dialog.scrollTop = 0;
      if (dialog.getBoundingClientRect().top < 0) {
        window.scrollTo({ top: pageTop, behavior: "instant" });
      }
    };
    window.addEventListener("resize", reframe);
    window.visualViewport?.addEventListener("resize", reframe);
    return () => {
      window.removeEventListener("resize", reframe);
      window.visualViewport?.removeEventListener("resize", reframe);
      close();
    };
  }, []);
  return (
    <dialog
      className={styles.modal}
      aria-label={title}
      ref={ref}
      onPointerDown={event => {
        outside.current = dismissOnBackdrop && event.isPrimary && event.button === 0 && onBackdrop(event);
      }}
      onPointerCancel={() => { outside.current = false; }}
      onClick={event => {
        const startedOutside = outside.current;
        outside.current = false;
        if (dismissOnBackdrop && startedOutside && onBackdrop(event)) onClose();
      }}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <header>
        <h2>{title}</h2>
        <button
          type="button"
          aria-label={"Close " + title.toLowerCase()}
          onClick={onClose}
        >
          ×
        </button>
      </header>
      {children}
    </dialog>
  );
}
