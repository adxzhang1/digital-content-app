import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, ChartColumn, Film, Heart, Images, MessageCircle, RefreshCw } from "lucide-react";
import Image from "next/image";
import { getInsights, insightsKey } from "@/features/create-post/create-post-api";
import {
  insightRanges, interactions, summarizeInsights, type InsightPost,
  type InsightRange, type Report,
} from "@/features/create-post/insights";
import { audiences } from "@/features/create-post/studio";
import type { PostVisibility } from "@/features/profile/profile-data";
import studio from "./page.module.css";
import styles from "./studio-insights.module.css";

const date = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", timeZone: "UTC" }).format;
const time = new Intl.DateTimeFormat("en", { timeStyle: "short", timeZone: "UTC" }).format;
const count = new Intl.NumberFormat("en").format;
const compact = new Intl.NumberFormat("en", { notation: "compact" }).format;

type Props = { username: string; profileId: string; onCreate: () => void };

export default function StudioInsights({ username, profileId, onCreate }: Props) {
  const [range, setRange] = useState<InsightRange>(30);
  const query = useQuery({
    queryKey: insightsKey(profileId),
    queryFn: ({ signal }) => getInsights(signal),
    staleTime: 60_000,
    gcTime: 60_000,
  });
  if (!query.data) {
    return query.isError ? (
      <div className={studio.empty} role="alert">
        Couldn’t load your insights.
        <button className={studio.button} onClick={() => void query.refetch()}>Try again</button>
      </div>
    ) : <p className={studio.loading} role="status" aria-label="Loading insights"><span /></p>;
  }

  const report = summarizeInsights(query.data, range);
  const { start, asOf, total, bars, audience, top } = report;
  return (
    <section className={styles.panel} aria-label="Post insights">
      <div className={styles.controls}>
        <div role="group" aria-label="Publication date" className={styles.ranges}>
          {insightRanges.map(days => (
            <button key={days} aria-pressed={days === range} onClick={() => setRange(days)}>{days} days</button>
          ))}
        </div>
        <button className={studio.icon} disabled={query.isFetching} aria-label="Refresh insights"
          onClick={() => void query.refetch()}>
          <RefreshCw size={17} />
        </button>
      </div>
      {query.isError && <p className={studio.error} role="alert">Refresh failed. Showing the last available snapshot.</p>}
      <p className={studio.hint}>
        Lifetime likes and comments on posts published {date(start)} – {date(asOf)} UTC.
        {" "}Updated {time(asOf)} UTC.
        {query.data.partial && <> <strong>Limited to the latest {query.data.posts.length} published posts.</strong></>}
        {total.posts > 0 && bars.some(bar => bar.partial) && " Hatched dates may be incomplete."}
      </p>
      {!total.posts ? (
        <div className={studio.empty}>
          <ChartColumn size={34} />
          <h2>No posts in this period</h2>
          <p>Try a longer range or publish something new to start tracking its performance.</p>
          <button className={studio.button} onClick={onCreate}>Create post</button>
        </div>
      ) : (
        <>
          <div className={styles.cards}>
            <div className={styles.chart}>
              <dl className={styles.metrics}>
                <div><dt>Interactions</dt><dd>{count(total.likes + total.comments)}</dd></div>
                <div><dt><Heart size={14} /> Likes</dt><dd>{count(total.likes)}</dd></div>
                <div><dt><MessageCircle size={14} /> Comments</dt><dd>{count(total.comments)}</dd></div>
              </dl>
              <PublicationChart bars={bars} key={range} />
            </div>
            <Breakdown audience={audience} posts={total.posts} />
          </div>
          <div className={styles.top}>
            <h2>Top posts</h2>
            <span>By interactions</span>
          </div>
          <ol className={studio.rows}>
            {top.map(post => <TopPost post={post} username={username} key={post.postId + post.thumbnailUrl} />)}
          </ol>
        </>
      )}
    </section>
  );
}

function PublicationChart({ bars }: Pick<Report, "bars">) {
  const [active, setActive] = useState<number>();
  const heights = bars.map(bar => bar.comments + bar.likes);
  const maximum = Math.max(...heights);
  const ceiling = Math.max(2, Math.ceil(maximum / 2) * 2);
  const selected = active ?? heights.indexOf(maximum);
  const dateSpan = ({ start, end }: Report["bars"][number]) =>
    start === end ? date(start) : date(start) + " – " + date(end);
  const summary = (bar: Report["bars"][number]) =>
    dateSpan(bar) + " · " + bar.posts + (bar.posts === 1 ? " post" : " posts")
    + (bar.partial ? " (partial)" : "");
  const current = bars[selected];

  return (
    <>
      <div className={styles.plot} role="group" aria-label="Interactions by publication date">
        <div className={styles.axis} aria-hidden="true">
          <span>{compact(ceiling)}</span>
          <span>{compact(ceiling / 2)}</span>
          <span>0</span>
        </div>
        <div className={styles.bars}>
          {bars.map((bar, i) => (
            <button
              key={bar.start}
              aria-label={`${summary(bar)}, ${count(bar.likes)} likes, ${count(bar.comments)} comments`}
              aria-pressed={i === selected}
              className={bar.partial ? styles.partial : undefined}
              onClick={() => setActive(i)}
              onFocus={() => setActive(i)}
              onPointerEnter={() => setActive(i)}
            >
              <span className={styles.stack} style={{ height: heights[i] / ceiling * 100 + "%" }}>
                <span className={styles.comments} style={{ flex: bar.comments }} />
                <span className={styles.likes} style={{ flex: bar.likes }} />
              </span>
            </button>
          ))}
        </div>
        <div className={styles.dates} aria-hidden="true">
          <span>{date(bars[0].start)}</span>
          <span>{date(bars[Math.floor(bars.length / 2)].start)}</span>
          <span>{date(bars[bars.length - 1].end)}</span>
        </div>
      </div>
      <div className={styles.selected}>
        <strong>{summary(current)}</strong>
        <span><Heart size={14} aria-label="Likes" /> {count(current.likes)}</span>
        <span><MessageCircle size={14} aria-label="Comments" /> {count(current.comments)}</span>
      </div>
    </>
  );
}

function Breakdown({ audience, posts }: Pick<Report, "audience"> & { posts: number }) {
  return (
    <section className={styles.audience} aria-label="Posts by audience">
      <h2>Posts by audience</h2>
      <p>{posts} {posts === 1 ? "post" : "posts"} published</p>
      <ul>
        {(Object.keys(audience) as PostVisibility[]).map(key => {
          const item = audience[key];
          if (key === "SIGNED_IN" && !item.posts) return null;
          return (
            <li key={key}>
              <div><strong>{audiences[key]}</strong><span>{item.posts}</span></div>
              <div className={styles.track}>
                <span style={{ width: item.posts / posts * 100 + "%" }} />
              </div>
              <small>{count(item.likes + item.comments)} interactions</small>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function TopPost({ post, username }: { post: InsightPost; username: string }) {
  const [failed, setFailed] = useState(false);
  const video = post.mediaType === "VIDEO";
  return (
    <li className={studio.row}>
      <a className={studio.open} href={`/profiles/${username}/posts/${post.postId}/`}>
        <span className={studio.thumb}>
          {post.thumbnailUrl && !failed ? (
            <Image width={58} height={74} src={post.thumbnailUrl} alt="" onError={() => setFailed(true)} />
          ) : video ? <Film size={18} /> : <Images size={18} />}
        </span>
        <span className={studio.summary}>
          <strong>{post.caption || (video ? "Video" : "Photo post")}</strong>
          <small>{date(Date.parse(post.createdAt))} · {audiences[post.visibility]}</small>
        </span>
        <span className={styles.score}>
          <strong>{count(interactions(post))}</strong>
          <small>{count(post.likeCount)} likes · {count(post.commentCount)} comments</small>
        </span>
        <ArrowUpRight size={16} />
      </a>
    </li>
  );
}
