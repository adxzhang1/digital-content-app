export type FeedPosition = {
  nextCursor?: string;
  followingPage?: { nextGroup?: string; moreHere?: string };
};

// Each first page points to the next group of follows. Once every group
// has had a turn, revisit the oldest unfinished one. Derive the queue from
// the current query's pages so refreshes and account changes start cleanly.
export function nextFeedCursor(
  last: FeedPosition,
  pages: readonly FeedPosition[],
  requested: readonly string[]
): string | undefined {
  if (!last.followingPage) {
    return last.nextCursor && !requested.includes(last.nextCursor) ? last.nextCursor : undefined;
  }
  const used = new Set(requested);
  const { nextGroup } = last.followingPage;
  if (nextGroup && !used.has(nextGroup)) return nextGroup;
  for (const page of pages) {
    const resume = page.followingPage?.moreHere;
    if (resume && !used.has(resume)) return resume;
  }
}
