"use client";

import { useQuery } from "@tanstack/react-query";
import { getProfile, profileQueryKey } from "@/features/profile/profile-api";
import { useProfilePosts } from "@/features/profile/use-profile-posts";
import { ProfileHeader } from "../profile-header";
import { ProfileLayout } from "../profile-layout";
import { ProfileLoading, ProfileRoute, ProfileUnavailable } from "../profile-route";
import { ProfilePostGrid } from "./profile-post-grid";

export function ProfilePage() {
  return (
    <ProfileLayout>
      <ProfileRoute>
        {({ username }) => <Creator username={username} />}
      </ProfileRoute>
    </ProfileLayout>
  );
}

function Creator({ username }: { username: string }) {
  const query = useQuery({
    queryKey: profileQueryKey(username),
    queryFn: ({ signal }) => getProfile(username, { cache: "no-store", signal }),
  });
  const posts = useProfilePosts(username, !!query.data);

  if (query.isPending) return <ProfileLoading />;
  if (query.isError) return <ProfileUnavailable retry={() => void query.refetch()} />;
  if (!query.data) return <ProfileUnavailable />;

  return (
    <>
      <title>{`${query.data.displayName} (@${username}) • Orbit`}</title>
      <ProfileHeader
        profile={query.data}
        hasMemberPosts={!!posts.data?.pages.some(page =>
          page.posts.some(post => post.visibility === "MEMBERS"))}
      />
      <ProfilePostGrid username={username} query={posts} />
    </>
  );
}
