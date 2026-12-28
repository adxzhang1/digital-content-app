import { useLayoutEffect } from "react";
import type { User } from "firebase/auth";
import { ownsSupportSession } from "./support-api";

export const discardQuestion = "Discard your unsent message?";

function leavesComposer(href: string) {
  const url = new URL(href, location.href);
  return url.origin !== location.origin || url.pathname !== location.pathname || url.search !== location.search;
}

export function useDraftGuard(user: User, dirty: boolean, sending: boolean) {
  useLayoutEffect(() => {
    if (!dirty) return;
    const { navigation } = window as Window & { navigation?: EventTarget };
    const question = sending ? "Leave while sending? Your message may still arrive." : discardQuestion;
    let approved = false;

    // Capture before Next handles a link, including the header and More menu.
    // Leave sign-out, access changes, new tabs and downloads alone.
    function follow(event: MouseEvent) {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey ||
          event.shiftKey || event.altKey || !(event.target instanceof Element)) return;
      const link = event.target.closest<HTMLAnchorElement>("a[href]");
      if (!link || link.hasAttribute("download") || (link.target && link.target !== "_self") ||
          !leavesComposer(link.href) || !ownsSupportSession(user)) return;
      if (!window.confirm(question)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      // A regular anchor can also fire beforeunload during this navigation.
      approved = true;
      window.setTimeout(() => { approved = false; }, 0);
    }

    function unload(event: BeforeUnloadEvent) {
      if (approved || !ownsSupportSession(user)) return;
      event.preventDefault();
      event.returnValue = true;
    }

    // Where supported, ask before Back or Forward commits. No extra history
    // entry, and no text or private request state saved for restoration.
    function traverse(event: Event) {
      const visit = event as Event & { navigationType: string; destination: { sameDocument: boolean; url: string } };
      if (visit.cancelable && visit.navigationType === "traverse" && visit.destination.sameDocument &&
          leavesComposer(visit.destination.url) && ownsSupportSession(user) && !window.confirm(question)) {
        visit.preventDefault();
      }
    }

    document.addEventListener("click", follow, true);
    window.addEventListener("beforeunload", unload);
    navigation?.addEventListener("navigate", traverse);
    return () => {
      document.removeEventListener("click", follow, true);
      window.removeEventListener("beforeunload", unload);
      navigation?.removeEventListener("navigate", traverse);
    };
  }, [user, dirty, sending]);
}
