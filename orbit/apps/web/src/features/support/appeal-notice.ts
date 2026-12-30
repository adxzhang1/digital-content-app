import { useLayoutEffect, useState } from "react";
import type { User } from "firebase/auth";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { ownsSupportSession, type Category, type SupportCase } from "./support-api";

export const appealPath = "/help/?category=APPEAL";
const handoff = ["notice-appeal"] as const;
const casePattern = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

type Notice = {
  caseId: string;
  matches: (candidate: User, accountId: string) => boolean;
  clear: () => void;
};

// Link.onNavigate only fires for a same-tab transition. An interrupted
// transition must not turn the next ordinary Help visit into an appeal.
export function offerAppeal(client: QueryClient, user: User, userId: string, caseId: string) {
  client.getQueryData<Notice>(handoff)?.clear();
  if (!ownsSupportSession(user) || !casePattern.test(caseId)) return;
  const controller = new AbortController();
  const deadline = Date.now() + 20_000;
  const timer = window.setTimeout(clear, 20_000);
  function clear() {
    controller.abort();
    window.clearTimeout(timer);
    if (client.getQueryData<Notice>(handoff)?.clear === clear) {
      client.removeQueries({ queryKey: handoff, exact: true });
    }
  }
  for (const event of ["click", "popstate", "pagehide"]) {
    window.addEventListener(event, clear, { capture: true, signal: controller.signal });
  }
  client.setQueryData<Notice>(handoff, {
    caseId,
    matches: (candidate, accountId) => candidate === user && accountId === userId &&
      ownsSupportSession(user) && Date.now() < deadline,
    clear,
  });
}

export function useAppealNotice(user: User, userId: string, category: Category, item?: SupportCase) {
  const client = useQueryClient();
  // Read once, consume at commit (render can be replayed in Strict Mode).
  // The editor mounts only after the private support request list loads.
  const [offer, setOffer] = useState(() => {
    const notice = client.getQueryData<Notice>(handoff);
    if (category !== "APPEAL" || !notice?.matches(user, userId)) return;
    return { notice, user, userId, id: item?.id, revision: item?.revision };
  });
  useLayoutEffect(() => {
    if (!offer) return;
    offer.notice.clear();
    const expire = () => setOffer(undefined);
    const timer = window.setTimeout(expire, 3 * 60_000);
    window.addEventListener("pagehide", expire);
    window.addEventListener("popstate", expire);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pagehide", expire);
      window.removeEventListener("popstate", expire);
    };
  }, [offer]);

  if (category !== "APPEAL" || offer?.user !== user || offer.userId !== userId ||
      offer.id !== item?.id || offer.revision !== item?.revision) return;
  return offer.notice.caseId;
}
