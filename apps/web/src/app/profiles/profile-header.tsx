import type { ReactNode } from "react";
import type { Profile } from "@/features/profile/profile-data";
import styles from "./profile-layout.module.css";

type ProfileHeaderProps = {
  profile: Pick<Profile, "username" | "displayName" | "image" | "counts" | "bio">;
  avatarAction?: ReactNode;
  subscription?: ReactNode;
  children?: ReactNode;
};

export function ProfileHeader({
  profile,
  avatarAction,
  subscription,
  children,
}: ProfileHeaderProps) {
  const { username, displayName, image, counts, bio } = profile;

  return (
    <section className={styles.profile} aria-label="Profile">
      <div className={styles.avatarColumn}>
        <div className={styles.avatar}>
          {image?.url ? (
            <img alt="" src={image.url} />
          ) : (
            <span aria-hidden="true">{displayName[0]?.toUpperCase()}</span>
          )}
          {avatarAction}
        </div>
      </div>

      <div className={styles.profileMain}>
        <h1>{username}</h1>
        {subscription}
        <dl className={styles.counts} aria-label="Profile counts">
          <div>
            <dd>{counts.posts}</dd>
            <dt>posts</dt>
          </div>
          <div>
            <dd>{counts.likes}</dd>
            <dt>likes</dt>
          </div>
        </dl>
      </div>

      <div className={styles.bio}>
        <strong>{displayName}</strong>
        {bio && <p>{bio}</p>}
        {children}
      </div>
    </section>
  );
}
