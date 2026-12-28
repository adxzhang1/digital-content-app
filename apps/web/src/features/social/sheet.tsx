import { openDialog } from "@/app/dialog-lifetime";
import { X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import styles from "./sheet.module.css";

export function Sheet({ title, close, children }: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [needsRoom, setNeedsRoom] = useState(false);
  useEffect(() => {
    const dialog = ref.current!;
    const closeDialog = openDialog(dialog);
    // The fixed dialog is positioned in the layout viewport. iOS pans a
    // smaller visual viewport over it while the keyboard is up.
    const viewport = window.visualViewport;
    function resetKeyboard() {
      delete dialog.dataset.keyboard;
      dialog.style.removeProperty("--visible-top");
      dialog.style.removeProperty("--visible-height");
    }
    function fitKeyboard() {
      if (window.innerHeight > window.innerWidth) setNeedsRoom(false);
      // Safari can retain stale keyboard dimensions after rotating back to
      // portrait. A short viewport alone doesn't mean anyone is typing.
      const active = document.activeElement;
      if (!(active instanceof HTMLInputElement) || active.type !== "text" || active.readOnly ||
          !dialog.contains(active) || !viewport || viewport.scale > 1.05 || window.innerHeight - viewport.height < 100) {
        resetKeyboard();
        return;
      }
      // Safari's landscape tab bar and keyboard can leave zero visible rows.
      // Never strand the viewer with an invisible text field or save button.
      if (viewport.height < 48) {
        active.blur();
        resetKeyboard();
        setNeedsRoom(true);
        return;
      }
      setNeedsRoom(false);
      dialog.dataset.keyboard = viewport.height < 200 ? "compact" : "open";
      dialog.style.setProperty("--visible-top", viewport.offsetTop + "px");
      dialog.style.setProperty("--visible-height", viewport.height + "px");
    }
    const lifetime = new AbortController();
    const { signal } = lifetime;
    // Give the focused field's submit or close button its click before
    // moving the sheet back down, even when no resize follows a blur.
    let blurFrame = 0;
    dialog.addEventListener("focusout", () => {
      cancelAnimationFrame(blurFrame);
      blurFrame = requestAnimationFrame(fitKeyboard);
    }, { signal });
    dialog.addEventListener("focusin", event => {
      if (event.target instanceof HTMLInputElement) fitKeyboard();
    }, { signal });
    viewport?.addEventListener("resize", fitKeyboard, { signal });
    viewport?.addEventListener("scroll", fitKeyboard, { signal });
    fitKeyboard();
    return () => {
      lifetime.abort();
      cancelAnimationFrame(blurFrame);
      closeDialog();
    };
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
        {needsRoom && <p className={styles.info} role="status">Rotate to portrait for more typing space.</p>}
        {children}
      </section>
    </dialog>,
    document.body,
  );
}
