"use client";

import { openDialog } from "@/app/dialog-lifetime";

import { useEffect, useRef, type ReactNode } from "react";
import styles from "./modal.module.css";

export function Modal({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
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
