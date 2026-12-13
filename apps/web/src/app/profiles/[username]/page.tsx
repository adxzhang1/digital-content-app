import { notFound } from "next/navigation";
import { ProfileHeader } from "../profile-header";
import { ProfileLayout } from "../profile-layout";
import { profileViewport } from "../profile-viewport";
import styles from "./page.module.css";
import { ProfilePostGrid } from "./profile-post-grid";
import { getProfile } from "@/features/profile/profile-api";
import { ProfileSubscriptionButton } from "@/features/subscriptions/profile-subscription-button";

export const viewport = profileViewport;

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
    <ProfileLayout>
      <ProfileHeader
        profile={profile}
        subscription={<ProfileSubscriptionButton profileId={profile.profileId} />}
      />

      <section aria-label="Posts">
        <div className={styles.feedTabs}>
          <span>Posts</span>
        </div>
        <ProfilePostGrid username={profile.username} />
      </section>
    </ProfileLayout>
  );
}
