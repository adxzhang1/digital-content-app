import { notFound } from "next/navigation";
import { TopNav } from "../../top-nav";
import styles from "./page.module.css";
import { ProfilePostGrid } from "./profile-post-grid";
import { getProfile } from "@/features/profile/profile-api";
import { ProfileSubscriptionButton } from "@/features/subscriptions/profile-subscription-button";

type ProfilePageProps = {
  params: Promise<{
    username: string;
  }>;
};

export default async function ProfilePage({ params }: ProfilePageProps) {
  const { username } = await params;
  const profile = await getProfile(username, {
    cache: "no-store",
  });

  if (!profile) {
    notFound();
  }

  return (
    <main className={styles.page}>
      <TopNav />

      <div className={styles.content}>
        <section className={styles.profile} aria-label="Profile">
          <div className={styles.avatarColumn}>
            <div className={styles.avatar} aria-hidden={!profile.image?.url}>
              {profile.image?.url ? <img alt="" src={profile.image.url} /> : profile.username[0]?.toUpperCase()}
            </div>
          </div>

          <div className={styles.profileMain}>
            <h1>{profile.username}</h1>

            <ProfileSubscriptionButton profileId={profile.profileId} />

            <dl className={styles.counts} aria-label="Profile counts">
              <div>
                <dd>{profile.counts.posts}</dd>
                <dt>posts</dt>
              </div>
              <div>
                <dd>{profile.counts.likes}</dd>
                <dt>likes</dt>
              </div>
            </dl>
          </div>

          <div className={styles.bio}>
            <strong>{profile.displayName}</strong>
            <p>{profile.bio}</p>
          </div>
        </section>

        <section className={styles.feed} aria-label="Posts">
          <div className={styles.feedTabs}>
            <span>Posts</span>
          </div>

          <ProfilePostGrid username={profile.username} />
        </section>
      </div>
    </main>
  );
}
