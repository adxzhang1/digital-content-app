import { useEffect } from "react";

export function useUnsavedEditor(
  dirty: boolean,
  busy: boolean,
  busyMessage = "Leave while saving? An upload could be interrupted or a post may still publish.",
) {
  useEffect(() => {
    if (!dirty && !busy) return;
    const { navigation } = window as Window & { navigation?: EventTarget };

    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }

    // The App Router may unmount the editor during popstate. Ask before the
    // traversal commits, without adding history entries that trap Back.
    function confirmLeave(event: Event) {
      const visit = event as Event & { navigationType: string; destination: { sameDocument: boolean } };
      if (!visit.cancelable || visit.navigationType !== "traverse" || !visit.destination.sameDocument) return;
      const question = busy ? busyMessage : "Discard your unsaved changes and leave the editor?";
      if (!window.confirm(question)) visit.preventDefault();
    }

    window.addEventListener("beforeunload", warn);
    navigation?.addEventListener("navigate", confirmLeave);
    return () => {
      window.removeEventListener("beforeunload", warn);
      navigation?.removeEventListener("navigate", confirmLeave);
    };
  }, [dirty, busy, busyMessage]);
}
