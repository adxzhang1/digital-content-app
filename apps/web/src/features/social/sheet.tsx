import { X } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import styles from "./sheet.module.css";

export function Sheet({ title, close, children }: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  return createPortal(
    <dialog
      ref={ref}
      className={styles.sheet}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onKeyDown={event => event.stopPropagation()}
      onWheel={event => event.stopPropagation()}
      onTouchStart={event => event.stopPropagation()}
      onTouchMove={event => event.stopPropagation()}
      onClick={event => {
        event.stopPropagation();
        if (event.target === event.currentTarget) close();
      }}
    >
      <section>
        <header>
          <h2>{title}</h2>
          <button type="button" onClick={close} aria-label="Close">
            <X size={20} aria-hidden />
          </button>
        </header>
        {children}
      </section>
    </dialog>,
    document.body,
  );
}
