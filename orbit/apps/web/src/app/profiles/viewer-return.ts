// The Navigation API is still optional on mobile. Where available, verify
// that Back really leads to the page that linked here, even after a replace.
type BrowserNavigation = {
  currentEntry: { index: number } | null;
  entries(): { url: string | null }[];
  activation?: { navigationType: string } | null;
};

export function canReturnToPostSource(username: string, signedInAs?: string) {
  if (!document.referrer || history.length < 2 || window.opener ||
      window.self !== window.top || location.hash || location.search) return false;
  const arrival = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  if (arrival?.type !== "navigate" || arrival.redirectCount) return false;

  try {
    const source = new URL(document.referrer);
    if (source.origin !== location.origin || source.username || source.password || source.hash) return false;
    const { navigation } = window as Window & { navigation?: BrowserNavigation };
    if (navigation) {
      const index = navigation.currentEntry?.index ?? 0;
      if (index < 1 || navigation.entries()[index - 1]?.url !== source.href) return false;
      if (navigation.activation && navigation.activation.navigationType !== "push") return false;
    }

    // Only return to surfaces that actually link to this kind of permalink.
    // Never navigate to a URL taken from a referrer or a query parameter.
    if (source.pathname === "/explore/") {
      return [...source.searchParams.keys()].every(key => ["q", "topic", "view", "search"].includes(key));
    }
    if (source.search) return false;
    if (source.pathname === "/saved/") return !!signedInAs;
    if (source.pathname === "/activity/" || source.pathname === "/me/") return signedInAs === username;
    return source.pathname === `/profiles/${encodeURIComponent(username)}/`;
  } catch {
    return false;
  }
}
