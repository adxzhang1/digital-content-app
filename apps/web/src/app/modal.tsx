"use client";

import { openDialog } from "@/app/dialog-lifetime";

import { useEffect, useRef, type MouseEvent, type ReactNode } from "react";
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
    const dialog = ref.current!;
    const closeDialog = openDialog(dialog);
    return closeDialog;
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
