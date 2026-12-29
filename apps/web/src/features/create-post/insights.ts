import type { PostVisibility } from "@digital-content/core/posts";

export type InsightPost = {
  postId: string;
  createdAt: string;
  visibility: PostVisibility;
  caption: string;
  mediaType: "IMAGE" | "VIDEO";
  likeCount: number;
  commentCount: number;
  thumbnailUrl?: string;
};

export type Insights = {
  asOf: string;
  partial: boolean;
  posts: InsightPost[];
};

export const insightRanges = [7, 30, 90] as const;
export type InsightRange = (typeof insightRanges)[number];

type Counts = { posts: number; likes: number; comments: number };

const daysPerBar = { 7: 1, 30: 5, 90: 10 };
const day = 86_400_000;

function counts(): Counts {
  return { posts: 0, likes: 0, comments: 0 };
}

function add(target: Counts, post: InsightPost) {
  target.likes += post.likeCount;
  target.comments += post.commentCount;
  target.posts++;
}

export function interactions(post: InsightPost) {
  return post.likeCount + post.commentCount;
}

// The API provides counters, not timestamped interactions. Attribute the
// current total to the post's UTC publication date in every presentation.
export function summarizeInsights(data: Insights, range: InsightRange) {
  const asOf = Date.parse(data.asOf);
  const today = Math.floor(asOf / day) * day;
  const start = today - (range - 1) * day;
  const step = daysPerBar[range] * day;
  const firstAvailable = Math.min(...data.posts.map(post => Date.parse(post.createdAt)));
  const bars = Array.from({ length: range / daysPerBar[range] }, (_, i) => ({
    ...counts(),
    start: start + i * step,
    end: start + (i + 1) * step - day,
    partial: data.partial && start + i * step < firstAvailable,
  }));
  const audience: Record<PostVisibility, Counts> = {
    PUBLIC: counts(), FOLLOWERS: counts(), MEMBERS: counts(), SIGNED_IN: counts(),
  };
  const total = counts();
  const top: InsightPost[] = [];
  for (const post of data.posts) {
    const time = Date.parse(post.createdAt);
    if (!Number.isFinite(time) || time < start || time > asOf) continue;
    add(total, post);
    add(bars[Math.floor((time - start) / step)], post);
    add(audience[post.visibility], post);
    top.push(post);
  }
  top.sort((a, b) => interactions(b) - interactions(a) ||
    Date.parse(b.createdAt) - Date.parse(a.createdAt));
  return { total, bars, audience, top: top.slice(0, 5), start, asOf };
}

export type Report = ReturnType<typeof summarizeInsights>;
