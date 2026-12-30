import { useEffect, useRef, useState } from "react";

// Unlike a single input, this dialog needs room for a search result and
// the save controls as well. iOS pans the visual viewport over the fixed
// dialog without changing the page's layout height.
export function useEditorViewport(removing: boolean) {
  const form = useRef<HTMLFormElement>(null);
  const [needsRoom, setNeedsRoom] = useState(false);

  useEffect(() => {
    const dialog = form.current?.closest("dialog");
    const viewport = window.visualViewport;
    if (!dialog || !viewport) return;
    let timer = 0;

    function reset() {
      if (!dialog?.hasAttribute("data-orbit-keyboard")) return;
      delete dialog.dataset.orbitKeyboard;
      dialog.style.removeProperty("--orbit-top");
      dialog.style.removeProperty("--orbit-room");
      dialog.scrollTop = 0;
    }

    function fit() {
      window.clearTimeout(timer);
      if (!dialog || !viewport || document.hidden) return;
      if (window.innerHeight > window.innerWidth) setNeedsRoom(false);
      // Safari can keep the old keyboard height after rotating or reopening.
      const field = document.activeElement;
      if (!(field instanceof HTMLInputElement) || !dialog.contains(field) ||
          viewport.scale > 1.05 || window.innerHeight - viewport.height < 100) {
        reset();
        return;
      }
      const room = Math.floor(viewport.height);
      const wide = window.matchMedia("(min-width: 540px) and (max-height: 500px)").matches;
      const minimum = wide ? 112 : 212; // two side-by-side columns or a single stack
      if (room < minimum) {
        // Safari can transiently report zero height during a rotation,
        // keyboard animation or app switch. Recheck after it settles.
        timer = window.setTimeout(() => {
          if (document.hidden || !document.hasFocus() || viewport.height >= minimum ||
              document.activeElement !== field) return;
          field.blur();
          reset();
          setNeedsRoom(true);
          dialog.scrollTop = 0;
        }, 350);
        return;
      }
      setNeedsRoom(false);
      dialog.dataset.orbitKeyboard = room < 260 ? "short" : room < 370 ? "small" : "open";
      dialog.style.setProperty("--orbit-top", Math.max(0, viewport.offsetTop) + "px");
      dialog.style.setProperty("--orbit-room", room + "px");
    }

    const lifetime = new AbortController();
    const { signal } = lifetime;
    viewport.addEventListener("resize", fit, { signal });
    viewport.addEventListener("scroll", fit, { signal });
    dialog.addEventListener("focusin", event => {
      if (event.target instanceof HTMLInputElement) fit();
    }, { signal });
    // Let a tap select a creator or clear search and refocus before moving rows.
    let blurFrame = 0;
    dialog.addEventListener("focusout", () => {
      cancelAnimationFrame(blurFrame);
      blurFrame = requestAnimationFrame(fit);
    }, { signal });
    document.addEventListener("visibilitychange", fit, { signal });
    fit();
    return () => {
      lifetime.abort();
      cancelAnimationFrame(blurFrame);
      window.clearTimeout(timer);
      reset();
    };
  }, [removing]);

  return { form, needsRoom };
}
